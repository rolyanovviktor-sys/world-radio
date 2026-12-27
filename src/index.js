import {radioIntent} from "./radio-intent.js";
import { PLAYER_URI, playerHtml, playerResource, playerLink } from "./player.js";
const RADIO_BROWSER_MIRRORS = [
  "https://de1.api.radio-browser.info",
  "https://nl1.api.radio-browser.info",
  "https://at1.api.radio-browser.info"
];

export const ALLOWED_RADIO_BROWSER_HOSTS = new Set([
  "de1.api.radio-browser.info",
  "nl1.api.radio-browser.info",
  "at1.api.radio-browser.info",
  "all.api.radio-browser.info"
]);


export const MAX_BODY_BYTES = 65536; // 64 KiB max incoming JSON-RPC body
export const MAX_UPSTREAM_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB max Radio Browser JSON response
export const DEFAULT_PROTOCOL_VERSION = "2025-11-25";
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
export const UPSTREAM_TIMEOUT_MS = 8000;
export const MAX_REDIRECTS = 3;
export const DEFAULT_RATE_LIMIT_MAX = 60;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60000;

const rateLimitBuckets = new Map();

function getClientRateLimitKey(request) {
  const cfIp = request.headers.get("cf-connecting-ip");
  if (cfIp && cfIp.trim()) return `ip:${cfIp.trim().slice(0, 64)}`;
  const xff = request.headers.get("x-forwarded-for");
  if (xff && xff.trim()) return `xff:${xff.split(",")[0].trim().slice(0, 64)}`;
  return "anonymous";
}

export function checkRateLimit(request, env = {}, nowMs = Date.now(), namespace = "") {
  const maxReq = parsePositiveIntEnv(env.RATE_LIMIT_MAX_REQUESTS, DEFAULT_RATE_LIMIT_MAX);
  const windowMs = parsePositiveIntEnv(env.RATE_LIMIT_WINDOW_MS, DEFAULT_RATE_LIMIT_WINDOW_MS);
  const key = namespace + getClientRateLimitKey(request);

  if (rateLimitBuckets.size > 5000) {
    for (const [k, entry] of rateLimitBuckets.entries()) {
      if (nowMs - entry.windowStart >= windowMs) {
        rateLimitBuckets.delete(k);
      }
    }
  }

  const current = rateLimitBuckets.get(key);
  if (!current || nowMs - current.windowStart >= windowMs) {
    rateLimitBuckets.set(key, { windowStart: nowMs, count: 1 });
    return { allowed: true, remaining: Math.max(0, maxReq - 1), retryAfterSec: 0 };
  }

  current.count += 1;
  if (current.count > maxReq) {
    const retryAfterSec = Math.max(1, Math.ceil((current.windowStart + windowMs - nowMs) / 1000));
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  return { allowed: true, remaining: Math.max(0, maxReq - current.count), retryAfterSec: 0 };
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const encA = new TextEncoder().encode(a);
  const encB = new TextEncoder().encode(b);
  if (encA.length !== encB.length) return false;
  let diff = 0;
  for (let i = 0; i < encA.length; i++) {
    diff |= encA[i] ^ encB[i];
  }
  return diff === 0;
}

export function isRequestAuthorized(request, env = {}) {
  const expectedToken = typeof env.MCP_AUTH_TOKEN === "string" ? env.MCP_AUTH_TOKEN.trim() : "";
  if (!expectedToken) {
    return true;
  }
  const authHeader = request.headers.get("authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  return timingSafeEqualStr(match[1].trim(), expectedToken);
}

const TOOLS = [
  {
    name: "radio_test",
    description: "Check stateless MCP endpoint reachability and allowlisted Radio Browser catalog connectivity.",
    inputSchema: {
      type: "object",
      properties: {
        ping: { type: "string", maxLength: 128, description: "Optional diagnostic tag" }
      },
      additionalProperties: false
    }
  },
  {
    name: "radio_search",
    description: "Search world radio stations by name, country, language or genre. Present the global station picker; do not claim audio started.",
    _meta: { ui: { resourceUri: PLAYER_URI }, "openai/outputTemplate": PLAYER_URI },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", maxLength: 120, description: "Station name or search term" },
        country: { type: "string", maxLength: 80, description: "Country name or ISO two-letter code, e.g. Germany or DE; omit for all countries" },
        language: { type: "string", maxLength: 80, description: "Language name, e.g. English" },
        tag: { type: "string", maxLength: 80, description: "Genre or tag, e.g. jazz" },
        limit: { type: "integer", minimum: 1, maximum: 25, default: 10 }
      },
      additionalProperties: false
    }
  },
  {
    name: "radio_play",
    description: "Use for requests to play radio even without a station title (e.g. «включи рок радио»). Pass the original request or genre/country/language. Select one matching station from the world catalog, return its actual name and player URL. Never claim native playback; opening the browser and pressing Play may be required.",
    _meta: { ui: { resourceUri: PLAYER_URI }, "openai/outputTemplate": PLAYER_URI },
    inputSchema: {
      type: "object",
      properties: {
        request: { type: "string", maxLength: 200, description: "Original user command, for example включи рок радио; no station name needed" },
        tag: { type: "string", maxLength: 80, description: "Optional genre, e.g. rock, jazz" },
        language: { type: "string", maxLength: 80, description: "Optional broadcast language" },
        query: { type: "string", maxLength: 120, description: "Optional station title when known" },
        streamUrl: { type: "string", maxLength: 2048, description: "Direct authorized HTTPS source only if already known; otherwise use request" },
        name: { type: "string", maxLength: 160, description: "Station display name" },
        country: { type: "string", maxLength: 80, description: "Station country" }
      },
      additionalProperties: false
    }
  },
  {
    name: "radio_stop",
    description: "Explain how to stop the browser player locally; does not control other widget instances or external devices.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: "radio_status",
    description: "Return stateless server status and explicit unconfirmed native playback status on Yandex Station Duo Max.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  }
];

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept, MCP-Protocol-Version, Authorization"
  };
}

function jsonRpcResult(id, result, status = 200) {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: id ?? null,
      result
    }),
    {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...corsHeaders()
      }
    }
  );
}

function jsonRpcError(id, code, message, status = 200, data = undefined) {
  const errObj = { code, message };
  if (data !== undefined) errObj.data = data;
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: id ?? null,
      error: errObj
    }),
    {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...corsHeaders(),
        ...(status === 401 ? {"WWW-Authenticate": "Bearer"} : {})
      }
    }
  );
}

function isPlainObject(val) {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function parsePositiveIntEnv(val, fallback) {
  if (val === undefined || val === null || String(val).trim() === "") return fallback;
  const n = Number(String(val).trim());
  if (!Number.isSafeInteger(n) || n <= 0) return fallback;
  return n;
}

export function isOriginAllowed(request, env = {}) {
  const originHeader = request.headers.get("origin");
  if (originHeader === null) {
    return true;
  }
  const trimmedOrigin = originHeader.trim();
  if (!trimmedOrigin) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(trimmedOrigin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }

  const configured = typeof env.ALLOWED_ORIGINS === "string" ? env.ALLOWED_ORIGINS.trim() : "";
  if (configured) {
    const allowedList = configured
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    return allowedList.includes(trimmedOrigin.toLowerCase());
  }

  try {
    const reqUrl = new URL(request.url);
    return parsed.origin.toLowerCase() === reqUrl.origin.toLowerCase();
  } catch {
    return false;
  }
}

function isJsonContentType(request) {
  const ct = request.headers.get("content-type");
  if (!ct || !ct.trim()) return false;
  const mediaType = ct.split(";")[0].trim().toLowerCase();
  return mediaType === "application/json" || mediaType.endsWith("+json");
}

function isAcceptHeaderValid(request) {
  const acceptHeader = request.headers.get("accept");
  if (acceptHeader === null || acceptHeader.trim() === "") {
    return true;
  }
  const tokens = acceptHeader.split(",").map((s) => s.trim().toLowerCase());
  return tokens.some(
    (t) =>
      t.startsWith("application/json") ||
      t.startsWith("text/event-stream") ||
      t.startsWith("*/*") ||
      t.startsWith("application/*")
  );
}

function abortable(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve(promise).then(
      value => { signal.removeEventListener("abort", abort); resolve(value); },
      error => { signal.removeEventListener("abort", abort); reject(error); }
    );
  });
}

export async function readBodyWithLimit(request, maxBytes = MAX_BODY_BYTES, timeoutMs = UPSTREAM_TIMEOUT_MS) {
  const clHeader = request.headers.get("content-length");
  if (clHeader !== null) {
    const trimmedCl = clHeader.trim();
    if (!/^\d+$/.test(trimmedCl)) {
      throw new Error("Invalid Content-Length header");
    }
    const parsedLen = Number(trimmedCl);
    if (!Number.isSafeInteger(parsedLen) || parsedLen < 0) {
      throw new Error("Invalid Content-Length header");
    }
    if (parsedLen > maxBytes) {
      throw new Error(`Request body exceeds maximum allowed size (${maxBytes} bytes)`);
    }
  }

  if (!request.body) {
    return "";
  }

  const reader = request.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  const decoder = new TextDecoder("utf-8");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Request body read timed out after ${timeoutMs}ms`)), timeoutMs);

  try {
    while (true) {
      const { done, value } = await abortable(reader.read(), controller.signal);
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          void reader.cancel().catch(() => {});
        } catch {
          // ignore
        }
        throw new Error(`Request body exceeds maximum allowed size (${maxBytes} bytes)`);
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally {
    clearTimeout(timer);
    if (controller.signal.aborted) void reader.cancel().catch(() => {});
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

function parseIPv4Octets(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map((x) => Number(x));
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts;
}

function expandIPv6Hextets(host) {
  let raw = host.toLowerCase();
  if (!raw.includes(":")) return null;

  const lastColon = raw.lastIndexOf(":");
  const tail = raw.slice(lastColon + 1);
  let ipv4TailHextets = null;
  if (tail.includes(".")) {
    const octets = parseIPv4Octets(tail);
    if (!octets) return null;
    ipv4TailHextets = [
      ((octets[0] << 8) | octets[1]) & 0xffff,
      ((octets[2] << 8) | octets[3]) & 0xffff
    ];
    raw = raw.slice(0, lastColon + 1) + "0:0";
  }

  const doubleColonParts = raw.split("::");
  if (doubleColonParts.length > 2) return null;

  let hextets = [];
  if (doubleColonParts.length === 2) {
    const left = doubleColonParts[0] ? doubleColonParts[0].split(":") : [];
    const right = doubleColonParts[1] ? doubleColonParts[1].split(":") : [];
    if (left.some((p) => !/^[0-9a-f]{1,4}$/.test(p)) || right.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) {
      return null;
    }
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return null;
    hextets = [
      ...left.map((p) => parseInt(p, 16)),
      ...Array(missing).fill(0),
      ...right.map((p) => parseInt(p, 16))
    ];
  } else {
    const parts = raw.split(":");
    if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) {
      return null;
    }
    hextets = parts.map((p) => parseInt(p, 16));
  }

  if (ipv4TailHextets) {
    hextets[6] = ipv4TailHextets[0];
    hextets[7] = ipv4TailHextets[1];
  }
  return hextets.length === 8 ? hextets : null;
}

export function isBlockedOrPrivateHost(hostname) {
  if (typeof hostname !== "string") return true;
  const h = hostname.replace(/^\[|\]$/g, "").trim().toLowerCase().replace(/\.+$/, "");
  if (!h) return true;

  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h.endsWith(".arpa")
  ) {
    return true;
  }

  if (/^0x[0-9a-f]+$/i.test(h) || /^\d+$/.test(h)) {
    return true;
  }

  // Reject ambiguous leading-zero octets or shorthand IPv4 addresses (e.g. 0177.0.0.1, 127.1)
  if (/^\d+(?:\.\d+){1,2}$/.test(h)) {
    return true;
  }
  const hasLeadingZeroOctet = h
    .split(".")
    .some((part) => part.length > 1 && part.startsWith("0"));
  if (hasLeadingZeroOctet && /^\d+(?:\.\d+){3}$/.test(h)) {
    return true;
  }

  const ipv4 = parseIPv4Octets(h);
  if (ipv4) {
    const [a, b] = ipv4;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }

  const ipv6 = expandIPv6Hextets(h);
  if (ipv6) {
    const [w0, w1, w2, w3, w4, w5, w6, w7] = ipv6;
    const isUnspecified = w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && w6 === 0 && w7 === 0;
    const isLoopback = w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && w6 === 0 && w7 === 1;
    if (isUnspecified || isLoopback) return true;
    if ((w0 & 0xfe00) === 0xfc00) return true;
    if ((w0 & 0xffc0) === 0xfe80) return true;
    if ((w0 & 0xff00) === 0xff00) return true;

    if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
      const a = (w6 >> 8) & 0xff;
      const b = w6 & 0xff;
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a >= 224) return true;
    }
    return false;
  }

  if (!h.includes(".")) {
    return true;
  }

  return false;
}

export function validatePublicStreamUrl(streamUrl) {
  if (!streamUrl) {
    throw new Error('Parameter "streamUrl" cannot be empty');
  }
  if (/[\u0000-\u0020\u007F-\u009F\u200B-\u200D\uFEFF\\]/.test(streamUrl)) {
    throw new Error('Parameter "streamUrl" contains invalid control, whitespace, or backslash characters');
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(streamUrl);
  } catch {
    throw new Error('Parameter "streamUrl" must be a valid URL');
  }
  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    throw new Error('Parameter "streamUrl" must use http or https protocol');
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new Error('Parameter "streamUrl" must not include embedded credentials');
  }
  if (isBlockedOrPrivateHost(parsedUrl.hostname)) {
    throw new Error('Parameter "streamUrl" must target a public host');
  }
  return parsedUrl.toString();
}

export function validateAllowlistedRadioBrowserUrl(urlStr) {
  const validated = validatePublicStreamUrl(urlStr);
  const parsed = new URL(validated);
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_RADIO_BROWSER_HOSTS.has(host)) {
    throw new Error(`Host "${host}" is not in allowed Radio Browser hosts`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Radio Browser upstream requests must use https");
  }
  return parsed.toString();
}

function validateOptionalString(obj, key, maxLen) {
  if (!Object.prototype.hasOwnProperty.call(obj, key) || obj[key] === undefined) {
    return undefined;
  }
  if (typeof obj[key] !== "string") {
    throw new Error(`Parameter "${key}" must be a string`);
  }
  const trimmed = obj[key].trim();
  if (trimmed.length > maxLen) {
    throw new Error(`Parameter "${key}" exceeds max length of ${maxLen}`);
  }
  return trimmed;
}

export function validateToolArguments(toolName, rawArgs) {
  if (rawArgs === undefined) rawArgs = {};
  if (!isPlainObject(rawArgs)) {
    throw new Error("Tool arguments must be a JSON object");
  }

  const allowedKeysByTool = {
    radio_test: ["ping"],
    radio_search: ["query", "country", "language", "tag", "limit"],
    radio_play: ["streamUrl", "name", "country", "request", "tag", "language", "query"],
    radio_stop: [],
    radio_status: []
  };

  const allowedKeys = allowedKeysByTool[toolName];
  if (!allowedKeys) {
    throw new Error(`Unknown tool: ${toolName}`);
  }

  for (const key of Object.keys(rawArgs)) {
    if (!allowedKeys.includes(key)) {
      throw new Error(`Unknown parameter "${key}" for tool "${toolName}"`);
    }
  }

  if (toolName === "radio_test") {
    const ping = validateOptionalString(rawArgs, "ping", 128);
    return ping !== undefined ? { ping } : {};
  }

  if (toolName === "radio_search") {
    const query = validateOptionalString(rawArgs, "query", 120);
    const country = validateOptionalString(rawArgs, "country", 80);
    const language = validateOptionalString(rawArgs, "language", 80);
    const tag = validateOptionalString(rawArgs, "tag", 80);

    let limit = 10;
    if (Object.prototype.hasOwnProperty.call(rawArgs, "limit") && rawArgs.limit !== undefined) {
      if (typeof rawArgs.limit !== "number" || !Number.isInteger(rawArgs.limit)) {
        throw new Error('Parameter "limit" must be an integer');
      }
      if (rawArgs.limit < 1 || rawArgs.limit > 25) {
        throw new Error('Parameter "limit" must be between 1 and 25');
      }
      limit = rawArgs.limit;
    }

    return {
      ...(query !== undefined ? { query } : {}),
      ...(country !== undefined ? { country } : {}),
      ...(language !== undefined ? { language } : {}),
      ...(tag !== undefined ? { tag } : {}),
      limit
    };
  }

  if (toolName === "radio_play") {
    const rawUrl = validateOptionalString(rawArgs, "streamUrl", 2048);
    const name = validateOptionalString(rawArgs, "name", 160);
    const country = validateOptionalString(rawArgs, "country", 80);
    const streamUrl = rawUrl !== undefined ? validatePublicStreamUrl(rawUrl) : undefined;

    return {
      ...(streamUrl !== undefined ? { streamUrl } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(country !== undefined ? { country } : {}),
      ...Object.fromEntries(["request","tag","language","query"].map(k=>[k,validateOptionalString(rawArgs,k,k==="request"?200:k==="query"?120:80)]).filter(([,v])=>v!==undefined))
    };
  }

  return {};
}

export function normalizeRadioBrowserStations(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i] || {};
    const url = String(item.url_resolved || item.url || "").trim();
    if (!url || seen.has(url)) continue;
    try {
      validatePublicStreamUrl(url);
    } catch {
      continue;
    }
    seen.add(url);
    out.push({
      id: String(item.stationuuid || `rb-${i + 1}`).trim(),
      name: String(item.name || `Station ${i + 1}`).trim(),
      streamUrl: url,
      country: String(item.country || "").trim(),
      language: String(item.language || "").trim(),
      tags: String(item.tags || "").trim(),
      codec: String(item.codec || "").trim(),
      bitrate: Number.isFinite(Number(item.bitrate)) && Number(item.bitrate) > 0
        ? Math.min(Math.floor(Number(item.bitrate)), 32000)
        : 0
    });
  }
  return out;
}

async function readResponseTextWithLimitAndSignal(resp, maxBytes, signal) {
  if (!resp.body) {
    return "";
  }
  const reader = resp.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  const decoder = new TextDecoder("utf-8");

  try {
    while (true) {
      if (signal && signal.aborted) {
        throw signal.reason || new Error("Upstream request aborted");
      }
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          void reader.cancel().catch(() => {});
        } catch {
          // ignore
        }
        throw new Error(`Upstream response exceeds max size of ${maxBytes} bytes`);
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally {
    if (signal?.aborted) void reader.cancel().catch(() => {});
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}

async function fetchAllowlistedWithRedirects(
  fetchFn,
  initialUrl,
  options = {},
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  maxResponseBytes = MAX_UPSTREAM_RESPONSE_BYTES
) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)),
    timeoutMs
  );

  try {
    let currentUrl = validateAllowlistedRadioBrowserUrl(initialUrl);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      currentUrl = validateAllowlistedRadioBrowserUrl(currentUrl);
      const resp = await abortable(fetchFn(currentUrl, {
        ...options,
        redirect: "manual",
        signal: controller.signal
      }), controller.signal);

      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers && typeof resp.headers.get === "function" ? resp.headers.get("location") : null;
        if (!loc || hop === MAX_REDIRECTS) {
          throw new Error(`Redirect limit exceeded or missing Location header (HTTP ${resp.status})`);
        }
        const resolvedRedirect = new URL(loc, currentUrl).toString();
        currentUrl = validateAllowlistedRadioBrowserUrl(resolvedRedirect);
        continue;
      }

      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} from ${new URL(currentUrl).hostname}`);
      }

      const rawText = await readResponseTextWithLimitAndSignal(resp, maxResponseBytes, controller.signal);
      return JSON.parse(rawText);
    }
    throw new Error("Too many redirects");
  } finally {
    clearTimeout(timer);
  }
}

export async function searchRadioBrowser(
  args = {},
  fetchFn = fetch,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  maxResponseBytes = MAX_UPSTREAM_RESPONSE_BYTES
) {
  const validArgs = validateToolArguments("radio_search", args);
  const limit = validArgs.limit;
  let lastError = null;

  for (const mirror of RADIO_BROWSER_MIRRORS) {
    try {
      const url = new URL(`${mirror}/json/stations/search`);
      url.searchParams.set("limit", String(limit));
      url.searchParams.set("hidebroken", "true");
      url.searchParams.set("order", "clickcount");
      url.searchParams.set("reverse", "true");
      if (validArgs.query) url.searchParams.set("name", validArgs.query);
      if (validArgs.country) {
        const country=validArgs.country;
        if (/^[A-Z]{2}$/.test(country)) url.searchParams.set("countrycode",country);
        else url.searchParams.set("country",country);
      }
      if (validArgs.language) url.searchParams.set("language", validArgs.language);
      if (validArgs.tag) url.searchParams.set("tag", validArgs.tag);

      const data = await fetchAllowlistedWithRedirects(
        fetchFn,
        url.toString(),
        {
          headers: {
            "User-Agent": "WorldRadioMCP/0.3 (Cloudflare Workers)",
            "Accept": "application/json"
          }
        },
        timeoutMs,
        maxResponseBytes
      );
      return {
        mirrorUsed: mirror,
        stations: normalizeRadioBrowserStations(data)
      };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error("All Radio Browser mirrors unreachable");
}

export async function handleToolCall(
  name,
  rawArgs,
  fetchFn = fetch,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  maxResponseBytes = MAX_UPSTREAM_RESPONSE_BYTES,
  effectiveDefaultVersion = DEFAULT_PROTOCOL_VERSION
) {
  const args = validateToolArguments(name, rawArgs);

  if (name === "radio_test") {
    let catalogCheck = { reachable: false, error: null };
    try {
      const res = await searchRadioBrowser(
        { limit: 1 },
        fetchFn,
        timeoutMs,
        maxResponseBytes
      );
      catalogCheck = {
        reachable: true,
        mirrorUsed: res.mirrorUsed,
        sampleFound: res.stations.length
      };
    } catch (err) {
      catalogCheck = {
        reachable: false,
        error: err && err.message ? err.message : String(err)
      };
    }
    const payload = {
      ok: true,
      stateless: true,
      server: "world-radio-mcp",
      transport: "streamable-http",
      protocolVersion: effectiveDefaultVersion,
      endpoint: "/mcp",
      ping: args.ping || "pong",
      nativePlaybackStarted: false,
      nativePlaybackConfirmed: false,
      catalogCheck
    };
    return {
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload
    };
  }

  if (name === "radio_search") {
    const result = await searchRadioBrowser(args, fetchFn, timeoutMs, maxResponseBytes);
    const payload = {
      stateless: true,
      count: result.stations.length,
      mirrorUsed: result.mirrorUsed,
      stations: result.stations,
      nativePlaybackStarted: false,
      nativePlaybackConfirmed: false
    };
    return {
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload
    };
  }

  if (name === "radio_play") {
    let station=args.streamUrl?{name:args.name||"Selected station",streamUrl:args.streamUrl,country:args.country||""}:null;
    let criteria=null;
    const requested=Boolean(args.request||args.tag||args.language||args.country||args.query||args.name);
    if(!station&&requested){
      criteria=radioIntent(args);
      const result=await searchRadioBrowser(criteria,fetchFn,timeoutMs,maxResponseBytes);
      const playable=result.stations.filter(item=>{
        try{const u=new URL(validatePublicStreamUrl(item.streamUrl));return u.protocol==="https:"&&!u.port&&u.hostname.includes(".")&&!/^(?:\d+\.){3}\d+$/.test(u.hostname)&&!/\.(local|localhost|internal|test|invalid)$/.test(u.hostname);}catch{return false;}
      });
      const desired=criteria.tag?.trim().toLowerCase();
      const rank=item=>{
        const tags=String(item.tags||"").toLowerCase().split(",").map(t=>t.trim());
        const match=!desired?0:tags.includes(desired)?4:tags.some(t=>t.split(/\s+/).includes(desired))?2:0;
        return match+(/^(MP3|AAC\+?)$/i.test(item.codec)?0.5:0);
      };
      station=playable.sort((a,b)=>rank(b)-rank(a))[0]||null;
    }
    const status=station?(station.streamUrl.startsWith("https:")?"awaiting_user_play":"unsupported_http_stream"):(requested?"no_matching_https_station":"choose_station");
    const message=station?"Выбрана радиостанция: "+station.name+(station.country?" ("+station.country+")":"")+".":requested?"Не найдено подходящей станции с HTTPS-потоком. Попробуйте другой жанр, язык или страну.":"Выберите станцию или укажите жанр.";
    const payload={stateless:true,status,playbackStarted:false,nativePlaybackStarted:false,nativePlaybackConfirmed:false,
      message,stationName:station?.name||null,selectedStation:station,criteria,
      reason:"Откройте ссылку проигрывателя и нажмите «Включить», если звук не начался. Сервер не управляет нативным воспроизведением Алисы."};
    return {content:[{type:"text",text:JSON.stringify(payload,null,2)}],structuredContent:payload};
  }

  if (name === "radio_stop") {
    const payload = {
      stateless: true,
      status: "stateless_ack_native_unconfirmed",
      stoppedInMcpState: false,
      nativePlaybackConfirmed: false,
      note: "Нажмите «Стоп» в активном проигрывателе. Сервер не может остановить звук в другом экземпляре виджета или на внешнем устройстве."
    };
    return {
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload
    };
  }

  if (name === "radio_status") {
    const payload = {
      stateless: true,
      server: "world-radio-mcp",
      protocolVersion: effectiveDefaultVersion,
      nativePlaybackStarted: false,
      nativePlaybackConfirmed: false,
      note: "Сервер работает в stateless-режиме и не запускает/не подтверждает фактический звук на Яндекс Станции Дуо Макс."
    };
    return {
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

function negotiateProtocolVersion(requestedVersion, fallbackVersion = DEFAULT_PROTOCOL_VERSION) {
  if (requestedVersion === undefined || requestedVersion === null || requestedVersion === "") {
    return fallbackVersion;
  }
  if (typeof requestedVersion !== "string" || !SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)) {
    return fallbackVersion;
  }
  return requestedVersion;
}

export async function handleMcpRequest(request, fetchFn = fetch, timeoutMs = UPSTREAM_TIMEOUT_MS, env = {}, {publicAlice = false, publicRadio = false} = {}) {
  const effectiveMaxBodyBytes = parsePositiveIntEnv(env.MAX_BODY_BYTES, MAX_BODY_BYTES);
  const effectiveMaxUpstreamBytes = parsePositiveIntEnv(env.MAX_UPSTREAM_RESPONSE_BYTES, MAX_UPSTREAM_RESPONSE_BYTES);
  const effectiveDefaultVersion =
    typeof env.DEFAULT_PROTOCOL_VERSION === "string" &&
    SUPPORTED_PROTOCOL_VERSIONS.includes(env.DEFAULT_PROTOCOL_VERSION.trim())
      ? env.DEFAULT_PROTOCOL_VERSION.trim()
      : DEFAULT_PROTOCOL_VERSION;

  const url = new URL(request.url);

  if (!isOriginAllowed(request, env)) {
    return jsonRpcError(
      null,
      -32600,
      "Forbidden: Origin header is not allowed",
      403
    );
  }

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  if (!isRequestAuthorized(request, env)) {
    return jsonRpcError(
      null,
      -32600,
      "Unauthorized: valid Bearer token required",
      401
    );
  }

  const rl = checkRateLimit(request, env, Date.now(), publicAlice ? "alice:" : publicRadio ? "radio-public:" : "");
  if (!rl.allowed) {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32000,
          message: "Rate limit exceeded"
        }
      }),
      {
        status: 429,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Retry-After": String(rl.retryAfterSec),
          ...corsHeaders()
        }
      }
    );
  }

  if (url.pathname === "/health") {
    return new Response(
      JSON.stringify({
        ok: true,
        stateless: true,
        service: "world-radio-mcp",
        protocolVersion: effectiveDefaultVersion,
        endpoint: "/mcp"
      }),
      { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() } }
    );
  }

  if (url.pathname !== (publicAlice ? "/alice/mcp" : publicRadio ? "/radio/mcp" : "/mcp")) {
    return new Response(
      JSON.stringify({ error: "Not Found. Use /mcp for Streamable HTTP MCP." }),
      { status: 404, headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() } }
    );
  }

  if (request.method === "GET") {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        error: {
          code: -32600,
          message: "Method Not Allowed: stateless Streamable HTTP MCP endpoint does not open server-initiated GET SSE streams."
        }
      }),
      {
        status: 405,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Allow": "POST, OPTIONS",
          ...corsHeaders()
        }
      }
    );
  }

  if (request.method !== "POST") {
    return jsonRpcError(null, -32600, "Method Not Allowed. Use POST on /mcp.", 405);
  }

  if (!isJsonContentType(request)) {
    return jsonRpcError(
      null,
      -32600,
      "Unsupported Media Type: POST /mcp requires Content-Type: application/json",
      415
    );
  }

  if (!isAcceptHeaderValid(request)) {
    return jsonRpcError(
      null,
      -32600,
      "Not Acceptable: client Accept header must allow application/json or text/event-stream",
      406
    );
  }

  let rawText;
  try {
    rawText = await readBodyWithLimit(request, effectiveMaxBodyBytes, timeoutMs);
  } catch (err) {
    const msg = err && err.message ? err.message : "Request body error";
    const status = msg.includes("timed out") ? 408 : 413;
    return jsonRpcError(null, -32600, msg, status);
  }

  let body;
  try {
    body = JSON.parse(rawText);
  } catch {
    return jsonRpcError(null, -32700, "Parse error: invalid JSON");
  }

  if (!isPlainObject(body)) {
    return jsonRpcError(null, -32600, "Invalid Request: JSON-RPC payload must be an object");
  }

  const hasId = Object.prototype.hasOwnProperty.call(body, "id");
  const id = hasId ? body.id : undefined;
  const method = body.method;

  if (body.jsonrpc !== "2.0" || typeof method !== "string" || !method) {
    return jsonRpcError(hasId ? id : null, -32600, "Invalid Request: expected JSON-RPC 2.0 object with method");
  }

  if (hasId && id !== null && typeof id !== "string" && typeof id !== "number") {
    return jsonRpcError(null, -32600, "Invalid Request: JSON-RPC id must be string, number, or null");
  }

  const headerVersion = request.headers.get("mcp-protocol-version");
  if (
    headerVersion &&
    method !== "initialize" &&
    !SUPPORTED_PROTOCOL_VERSIONS.includes(headerVersion)
  ) {
    return jsonRpcError(
      hasId ? id : null,
      -32600,
      `Unsupported MCP-Protocol-Version header: ${headerVersion}`,
      400
    );
  }

  if (!hasId) {
    return new Response(null, { status: 202, headers: corsHeaders() });
  }

  if (method === "ping") {
    return jsonRpcResult(id, {});
  }

  if (method === "initialize") {
    if (Object.prototype.hasOwnProperty.call(body, "params") && body.params !== undefined && !isPlainObject(body.params)) {
      return jsonRpcError(id, -32602, "Invalid params: params must be an object");
    }
    const params = isPlainObject(body.params) ? body.params : {};
    let negotiatedVersion;
    try {
      negotiatedVersion = negotiateProtocolVersion(
        params.protocolVersion ?? headerVersion,
        effectiveDefaultVersion
      );
    } catch (err) {
      return jsonRpcError(
        id,
        -32602,
        err && err.message ? err.message : "Unsupported MCP protocolVersion"
      );
    }
    return jsonRpcResult(id, {
      protocolVersion: negotiatedVersion,
      capabilities: {
        tools: {}, ...(publicAlice ? {} : {resources: {}})
      },
      serverInfo: {
        name: publicAlice ? "world-radio-alice" : publicRadio ? "world-radio-public" : "world-radio-mcp",
        version: "0.5.2"
      }
    });
  }

  if (method === "resources/list") return jsonRpcResult(id, { resources: publicAlice ? [] : [playerResource()] });
  if (method === "resources/templates/list") return jsonRpcResult(id, { resourceTemplates: [] });
  if (method === "resources/read") {
    if (publicAlice || body.params?.uri !== PLAYER_URI) return jsonRpcError(id, -32002, "Resource not found");
    const resource = playerResource();
    return jsonRpcResult(id, { contents: [{ uri: resource.uri, mimeType: resource.mimeType, text: playerHtml(true), _meta: resource._meta }] });
  }
  if (method === "tools/list") {
    const tools = TOOLS.map(({_meta, ...tool}) => {
      // These RPCs only query public data or return local playback instructions.
      // No audio is fetched or started, no account/device is modified.
      const annotations = {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: ["radio_test", "radio_search", "radio_play"].includes(tool.name),
        idempotentHint: true
      };
      if (publicAlice) return {...tool, annotations};
      // Declare anonymous access only for the public ChatGPT route; preserve the protected route.
      const meta = publicRadio ? {..._meta, securitySchemes: [{type: "noauth"}]} : _meta;
      return {...tool, annotations, ...(meta ? {_meta: meta} : {})};
    });
    return jsonRpcResult(id, {tools});
  }

  if (method === "tools/call") {
    if (!isPlainObject(body.params)) {
      return jsonRpcError(id, -32602, "Invalid params: params must be an object");
    }
    const toolName = body.params.name;
    if (typeof toolName !== "string" || !toolName.trim()) {
      return jsonRpcError(id, -32602, "Invalid params: missing or invalid tool name");
    }
    try {
      const result = await handleToolCall(
        toolName.trim(),
        body.params.arguments,
        fetchFn,
        timeoutMs,
        effectiveMaxUpstreamBytes,
        effectiveDefaultVersion
      );
      if (["radio_play", "radio_search"].includes(toolName.trim())) {
        const payload = result.structuredContent;
        payload.playerUrl = playerLink(url.origin, payload.selectedStation || null);
        if(Array.isArray(payload.stations)) {
          payload.stations = payload.stations.map(station => ({
            ...station, playerUrl: playerLink(url.origin, station)
          }));
        }
        result.content[0].text = JSON.stringify(payload, null, 2);
      }
      if ((publicAlice || publicRadio) && ["radio_status","radio_test","radio_stop"].includes(toolName.trim())) {
        result.structuredContent.endpoint = url.pathname;
        result.structuredContent.authentication = "none";
        result.structuredContent.playerUrl = playerLink(url.origin,null);
        result.structuredContent.audioCheckUrl = new URL("/audio-check",url.origin).href;
        result.content[0].text = JSON.stringify(result.structuredContent,null,2);
      }
      return jsonRpcResult(id, result);
    } catch (err) {
      const msg = err && err.message ? err.message : "Tool execution failed";
      const isValidationError =
        msg.startsWith("Tool arguments") ||
        msg.startsWith("Unknown parameter") ||
        msg.startsWith("Parameter ");
      return jsonRpcError(id, isValidationError ? -32602 : -32603, msg);
    }
  }

  return jsonRpcError(id, -32601, `Method not found: ${method}`);
}


/** Resolve a natural-language request to catalog metadata; never fetch the station audio. */
export async function handleRadioCommand(request,fetchFn=fetch,env={}){
 const headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
 const reply=(body,status=200)=>Response.json(body,{status,headers});
 if(request.method!=="POST")return new Response(null,{status:405,headers:{...headers,Allow:"POST"}});
 if(!isOriginAllowed(request,{}))return reply({error:"Forbidden origin"},403);
 if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")return reply({error:"Expected JSON"},415);
 let body;try{body=JSON.parse(await readBodyWithLimit(request,2048,4000));}catch{return reply({error:"Invalid request"},400);}
 if(!isPlainObject(body)||Object.keys(body).some(k=>k!=="request")||typeof body.request!=="string"||!body.request.trim()||body.request.length>200)return reply({error:"Введите запрос длиной до 200 символов."},400);
 const rate=checkRateLimit(request,{RATE_LIMIT_MAX_REQUESTS:20,RATE_LIMIT_WINDOW_MS:60000},Date.now(),"command:");
 if(!rate.allowed)return reply({error:"Слишком много запросов. Повторите позже."},429);
 try{
  const result=await handleToolCall("radio_play",{request:body.request},fetchFn,4000,MAX_UPSTREAM_RESPONSE_BYTES);
  const payload=result.structuredContent;
  payload.playerUrl=playerLink(new URL(request.url).origin,payload.selectedStation);
  return reply(payload);
 }catch{return reply({error:"Каталог временно недоступен. Повторите попытку."},502);}
}

/** Public, read-only catalog route: provider metadata only, never audio. */
export async function handleCatalogRequest(request, fetchFn=fetch, env={}) {
  const headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
  const reply=(body,status=200,extra={})=>Response.json(body,{status,headers:{...headers,...extra}});
  if(request.method!=="GET")return reply({error:"Method not allowed"},405,{Allow:"GET"});
  const url=new URL(request.url);
  if(url.search.length>2048)return reply({error:"Search parameters too long"},400);
  const fields=["query","country","language","tag","limit"];
  if([...url.searchParams.keys()].some(key=>!fields.includes(key)||url.searchParams.getAll(key).length!==1))return reply({error:"Invalid search parameters"},400);
  let args={};
  for(const key of fields)if(url.searchParams.has(key))args[key]=key==="limit"?Number(url.searchParams.get(key)):url.searchParams.get(key);
  try{args=validateToolArguments("radio_search",args);}catch{return reply({error:"Invalid search parameters"},400);}
  const rate=checkRateLimit(new Request(request.url,{headers:{"cf-connecting-ip":"catalog:"+(request.headers.get("cf-connecting-ip")||"anonymous")}}),{RATE_LIMIT_MAX_REQUESTS:20,RATE_LIMIT_WINDOW_MS:60000});
  if(!rate.allowed)return reply({error:"Too many searches. Try again later."},429,{"Retry-After":String(rate.retryAfterSec)});
  try{
    const result=await searchRadioBrowser(args,fetchFn,parsePositiveIntEnv(env.UPSTREAM_TIMEOUT_MS,UPSTREAM_TIMEOUT_MS),parsePositiveIntEnv(env.MAX_UPSTREAM_RESPONSE_BYTES,MAX_UPSTREAM_RESPONSE_BYTES));
    const stations=result.stations.slice(0,args.limit).map(station=>({...station,playerUrl:playerLink(url.origin,station)}));
    return reply({stations,count:stations.length,playerUrl:playerLink(url.origin,null)});
  }catch{return reply({error:"Radio catalog temporarily unavailable"},502);}
}

export default {
  async fetch(request, env, ctx) {
    if (typeof env?.MCP_AUTH_TOKEN !== "string" || !env.MCP_AUTH_TOKEN.trim()) {
      return new Response("Service unavailable: authentication is not configured", { status: 503 });
    }
    const timeoutMs = parsePositiveIntEnv(env && env.UPSTREAM_TIMEOUT_MS, UPSTREAM_TIMEOUT_MS);
    return handleMcpRequest(request, fetch, timeoutMs, env || {});
  }
};
