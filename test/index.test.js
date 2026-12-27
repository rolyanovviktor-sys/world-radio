import { describe, it, expect } from "vitest";
import worker, {
  handleMcpRequest,
  handleToolCall,
  searchRadioBrowser,
  validateToolArguments,
  normalizeRadioBrowserStations,
  isBlockedOrPrivateHost,
  validatePublicStreamUrl,
  validateAllowlistedRadioBrowserUrl,
  MAX_BODY_BYTES,
  DEFAULT_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS
} from "../src/index.js";

function makePostRequest(payload, headers = {}, url = "https://world-radio-mcp.example.workers.dev/mcp") {
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...headers
    },
    body: typeof payload === "string" ? payload : JSON.stringify(payload)
  });
}

describe("World Radio MCP comprehensive unit, integration, and security suite", () => {
  it("supports standard MCP ping method returning empty result object", async () => {
    const res = await handleMcpRequest(
      makePostRequest({ jsonrpc: "2.0", id: "ping-1", method: "ping" })
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      jsonrpc: "2.0",
      id: "ping-1",
      result: {}
    });
  });

  it("handles health endpoint and rejects unknown paths with 404", async () => {
    const healthRes = await handleMcpRequest(
      new Request("https://world-radio-mcp.example.workers.dev/health", { method: "GET" })
    );
    expect(healthRes.status).toBe(200);
    const healthJson = await healthRes.json();
    expect(healthJson.ok).toBe(true);
    expect(healthJson.stateless).toBe(true);

    const notFoundRes = await handleMcpRequest(
      new Request("https://world-radio-mcp.example.workers.dev/unknown", { method: "GET" })
    );
    expect(notFoundRes.status).toBe(404);
  });

  it("negotiates supported MCP protocol versions and rejects unsupported ones", async () => {
    for (const ver of SUPPORTED_PROTOCOL_VERSIONS) {
      const res = await handleMcpRequest(
        makePostRequest({
          jsonrpc: "2.0",
          id: `init-${ver}`,
          method: "initialize",
          params: { protocolVersion: ver, clientInfo: { name: "alice-test", version: "1.0.0" } }
        })
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.result.protocolVersion).toBe(ver);
      expect(json.result.capabilities).toEqual({ tools: {}, resources: {} });
    }

    const badVerRes = await handleMcpRequest(
      makePostRequest({
        jsonrpc: "2.0",
        id: "init-bad",
        method: "initialize",
        params: { protocolVersion: "1999-01-01" }
      })
    );
    const badVerJson = await badVerRes.json();
    expect(badVerJson.result.protocolVersion).toBe(DEFAULT_PROTOCOL_VERSION);
  });

  it("rejects non-object params in initialize and tools/call", async () => {
    const initBadParams = await handleMcpRequest(
      makePostRequest({
        jsonrpc: "2.0",
        id: 10,
        method: "initialize",
        params: ["invalid"]
      })
    );
    expect((await initBadParams.json()).error.code).toBe(-32602);

    const callBadParams = await handleMcpRequest(
      makePostRequest({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: null
      })
    );
    expect((await callBadParams.json()).error.code).toBe(-32602);
  });

  it("propagates effectiveDefaultVersion into radio_test and radio_status responses (regression)", async () => {
    const mockFetch = async () =>
      new Response(
        JSON.stringify([
          {
            stationuuid: "st-1",
            name: "Radio Luebeck",
            url_resolved: "https://s35.derstream.net/radioluebeck-192.mp3",
            country: "Germany",
            language: "German",
            tags: "news",
            codec: "MP3",
            bitrate: 192
          }
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );

    const testRes = await handleMcpRequest(
      makePostRequest({
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: { name: "radio_test", arguments: { ping: "check" } }
      }),
      mockFetch,
      5000,
      { DEFAULT_PROTOCOL_VERSION: "2025-06-18" }
    );
    const testJson = await testRes.json();
    expect(testJson.result.structuredContent.protocolVersion).toBe("2025-06-18");

    const statusRes = await handleMcpRequest(
      makePostRequest({
        jsonrpc: "2.0",
        id: 22,
        method: "tools/call",
        params: { name: "radio_status", arguments: {} }
      }),
      mockFetch,
      5000,
      { DEFAULT_PROTOCOL_VERSION: "2025-06-18" }
    );
    const statusJson = await statusRes.json();
    expect(statusJson.result.structuredContent.protocolVersion).toBe("2025-06-18");
  });

  it("blocks disallowed Origin header with 403 Forbidden and allows configured Origin", async () => {
    const blocked = await handleMcpRequest(
      makePostRequest(
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { Origin: "https://evil.example.com" }
      )
    );
    expect(blocked.status).toBe(403);

    const allowed = await handleMcpRequest(
      makePostRequest(
        { jsonrpc: "2.0", id: 2, method: "ping" },
        { Origin: "https://allowed-client.example.com" }
      ),
      fetch,
      8000,
      { ALLOWED_ORIGINS: "https://allowed-client.example.com" }
    );
    expect(allowed.status).toBe(200);
  });

  it("rejects non-JSON Content-Type (415), GET on /mcp (405), and invalid Accept (406)", async () => {
    expect(
      (
        await handleMcpRequest(
          makePostRequest({ jsonrpc: "2.0", id: 1, method: "ping" }, { "Content-Type": "text/plain" })
        )
      ).status
    ).toBe(415);

    expect(
      (
        await handleMcpRequest(
          new Request("https://world-radio-mcp.example.workers.dev/mcp", { method: "GET" })
        )
      ).status
    ).toBe(405);

    expect(
      (
        await handleMcpRequest(
          makePostRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { Accept: "text/plain" })
        )
      ).status
    ).toBe(406);
  });

  it("enforces request body size limit with 413 and handles notifications with 202 empty body", async () => {
    const oversized = "a".repeat(MAX_BODY_BYTES + 64);
    const tooLarge = await handleMcpRequest(makePostRequest(oversized));
    expect(tooLarge.status).toBe(413);

    const notif = await handleMcpRequest(
      makePostRequest({ jsonrpc: "2.0", method: "notifications/initialized" })
    );
    expect(notif.status).toBe(202);
    expect(await notif.text()).toBe("");
  });

  it("operates in stateless mode without trusting CF-Connecting-IP or _clientId", async () => {
    const first = await handleMcpRequest(
      makePostRequest(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "radio_play",
            arguments: {
              name: "Station Alpha",
              streamUrl: "https://s35.derstream.net/radioluebeck-192.mp3",
              _clientId: "spoofed-client"
            }
          }
        },
        { "CF-Connecting-IP": "1.2.3.4" }
      )
    );
    // Unknown parameter _clientId must be rejected by strict schema validation
    expect((await first.json()).error.code).toBe(-32602);

    const validPlay = await handleMcpRequest(
      makePostRequest(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "radio_play",
            arguments: {
              name: "Station Alpha",
              streamUrl: "https://s35.derstream.net/radioluebeck-192.mp3"
            }
          }
        },
        { "CF-Connecting-IP": "1.2.3.4" }
      )
    );
    const playData = (await validPlay.json()).result.structuredContent;
    expect(playData.stateless).toBe(true);
    expect(playData.playbackStarted).toBe(false);
    expect(playData.nativePlaybackStarted).toBe(false);
    expect(playData.nativePlaybackConfirmed).toBe(false);
  });

  it("blocks private/loopback/IPv6/numeric SSRF targets, control chars, and non-allowlisted Radio Browser hosts", () => {
    expect(isBlockedOrPrivateHost("::ffff:127.0.0.1")).toBe(true);
    expect(isBlockedOrPrivateHost("::ffff:10.0.0.5")).toBe(true);
    expect(isBlockedOrPrivateHost("fd12:3456::1")).toBe(true);
    expect(isBlockedOrPrivateHost("100.64.0.1")).toBe(true);
    expect(isBlockedOrPrivateHost("2130706433")).toBe(true);
    expect(() => validatePublicStreamUrl("https://example.com/stream.mp3\\evil")).toThrow();
    expect(() =>
      validateAllowlistedRadioBrowserUrl("https://evil.example.com/json/stations/search")
    ).toThrow();
    expect(
      validateAllowlistedRadioBrowserUrl("https://de1.api.radio-browser.info/json/stations/search")
    ).toBe("https://de1.api.radio-browser.info/json/stations/search");
  });

  it("blocks redirect to non-allowlisted target and enforces upstream response byte cap", async () => {
    const redirectFetch = async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "https://evil.example.com/json/stations/search" }
      });

    const redirectRes = await handleMcpRequest(
      makePostRequest({
        jsonrpc: "2.0",
        id: 50,
        method: "tools/call",
        params: { name: "radio_search", arguments: { query: "Test" } }
      }),
      redirectFetch
    );
    expect((await redirectRes.json()).error.code).toBe(-32603);

    const hugePayload = JSON.stringify([
      { name: "X", url_resolved: "https://s35.derstream.net/radioluebeck-192.mp3" }
    ]).repeat(50);
    const hugeFetch = async () =>
      new Response(hugePayload, {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });

    const hugeRes = await handleMcpRequest(
      makePostRequest({
        jsonrpc: "2.0",
        id: 51,
        method: "tools/call",
        params: { name: "radio_search", arguments: { query: "Test" } }
      }),
      hugeFetch,
      5000,
      { MAX_UPSTREAM_RESPONSE_BYTES: "64" }
    );
    expect((await hugeRes.json()).error.code).toBe(-32603);
  });

  it("supports search by query, country, language, and tag and normalizes station fields", async () => {
    let requestedUrl = "";
    const mockSearchFetch = async (url) => {
      requestedUrl = String(url);
      return new Response(
        JSON.stringify([
          {
            stationuuid: "uuid-1",
            name: "Jazz FM",
            url_resolved: "https://stream.example.org/jazz.mp3",
            country: "United Kingdom",
            language: "English",
            tags: "jazz,soul",
            codec: "MP3",
            bitrate: 999999
          }
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const res = await searchRadioBrowser(
      { query: "Jazz", country: "United Kingdom", language: "English", tag: "jazz", limit: 5 },
      mockSearchFetch
    );
    expect(requestedUrl).toContain("name=Jazz");
    expect(requestedUrl).toContain("country=United+Kingdom");
    expect(requestedUrl).toContain("language=English");
    expect(requestedUrl).toContain("tag=jazz");
    expect(res.stations).toHaveLength(1);
    expect(res.stations[0].bitrate).toBe(32000);
    expect(DEFAULT_PROTOCOL_VERSION).toBe("2025-11-25");
    expect(typeof worker.fetch).toBe("function");
  });

  it("enforces bearer auth when MCP_AUTH_TOKEN is set and rate limits excessive requests with 429", async () => {
    const unauth = await handleMcpRequest(
      makePostRequest({ jsonrpc: "2.0", id: 1, method: "ping" }),
      fetch,
      8000,
      { MCP_AUTH_TOKEN: "secret-token-123" }
    );
    expect(unauth.status).toBe(401);

    const authOk = await handleMcpRequest(
      makePostRequest(
        { jsonrpc: "2.0", id: 2, method: "ping" },
        { Authorization: "Bearer secret-token-123" }
      ),
      fetch,
      8000,
      { MCP_AUTH_TOKEN: "secret-token-123" }
    );
    expect(authOk.status).toBe(200);

    const rlEnv = { RATE_LIMIT_MAX_REQUESTS: "2", RATE_LIMIT_WINDOW_MS: "60000" };
    const r1 = await handleMcpRequest(
      makePostRequest({ jsonrpc: "2.0", id: 3, method: "ping" }, { "CF-Connecting-IP": "9.9.9.9" }),
      fetch,
      8000,
      rlEnv
    );
    const r2 = await handleMcpRequest(
      makePostRequest({ jsonrpc: "2.0", id: 4, method: "ping" }, { "CF-Connecting-IP": "9.9.9.9" }),
      fetch,
      8000,
      rlEnv
    );
    const r3 = await handleMcpRequest(
      makePostRequest({ jsonrpc: "2.0", id: 5, method: "ping" }, { "CF-Connecting-IP": "9.9.9.9" }),
      fetch,
      8000,
      rlEnv
    );
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
  });

  it("blocks trailing-dot localhost. and normalized hosts", () => {
    expect(isBlockedOrPrivateHost("localhost.")).toBe(true);
    expect(isBlockedOrPrivateHost("LOCALHOST")).toBe(true);
  });

  it("blocks shorthand and leading-zero octal IPv4 addresses (regression)", () => {
    expect(isBlockedOrPrivateHost("127.1")).toBe(true);
    expect(isBlockedOrPrivateHost("0177.0.0.1")).toBe(true);
    expect(isBlockedOrPrivateHost("10.0.1")).toBe(true);
    expect(isBlockedOrPrivateHost("8.8.8.8")).toBe(false);
    expect(isBlockedOrPrivateHost("1.1.1.1")).toBe(false);
    expect(isBlockedOrPrivateHost("10.0.0.1")).toBe(true);
  });

  it("rejects zero-width and control characters in streamUrl (regression)", () => {
    expect(() => validatePublicStreamUrl("https://example.com/stream\u200b.mp3")).toThrow();
    expect(() => validatePublicStreamUrl("https://example.com/stream\u0007.mp3")).toThrow();
  });
});
