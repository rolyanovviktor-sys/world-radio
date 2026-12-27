# World Radio MCP

Cloudflare Worker for Streamable HTTP MCP. Version 0.4 adds an MCP Apps browser player with local Play, Stop, volume, and buffering/error status. Remote native audio control is not implemented.

## OAuth for ChatGPT

- MCP endpoint: `https://<worker-host>/mcp`.
- OAuth 2.1 authorization-code flow with S256 PKCE, dynamic client registration and refresh tokens. Only supported ChatGPT HTTPS callback URLs are allowed.
- Use the existing `OAUTH_KV` KV binding. The owner login secret is `OAUTH_LOGIN_SECRET` (optional) or the existing `MCP_AUTH_TOKEN`. It must be a high-entropy secret of at least 32 characters. Enter it **only on the Worker authorization page**, never send it to the MCP endpoint, GitHub or chat. Static Bearer authentication is not supported on the deployed entry point.
- `OAUTH_RESOURCE_URL` optionally pins the exact HTTPS MCP URL (recommended for a single production hostname). No trailing slash.
- `/health` returns readiness; `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource/mcp` expose discovery.
- Access tokens expire in one hour, refresh tokens in 30 days. Consent records are stored in a SQLite Durable Object via the OAUTH_CONSENT binding, with atomic take and 10-minute expiry. Existing registered clients, grants and tokens remain in Cloudflare KV (which is eventually consistent); isolate-local login throttling is best effort, not a distributed rate limit. Do not rely on it as the sole control against brute force; use a random owner secret.
- Existing static-token clients must reconnect through OAuth. No automatic migration of old tokens.

## Testing

`npm install`, `npm test`, `npm run test:node`. GitHub Actions additionally builds with Wrangler dry-run and starts a local Worker with a test-only secret and local KV to execute `node --test test/oauth.integration.mjs`. No production credentials are used. A successful local integration run does not verify a live Cloudflare deployment or a ChatGPT connector session.

## Browser player

Call radio_play to open the MCP resource and press Play. No audio loads before the user clicks. The inline widget permits the original configured stream origin only; other authorized public HTTPS sources can be opened in the standalone Worker /player page using the returned playerUrl. No server audio proxy is provided. Playback and stop are local to the player instance. HTTP-only sources and unsupported formats are not playable here. Use only sources you are authorized to access. Server status does not prove audible playback. This implementation does not control the Yandex Station or other widget instances.

## Consent storage migration

The new Durable Object namespace uses SQLite (available on Workers Free). No existing KV registrations, tokens or secrets are changed. The new implementation deliberately does not read old KV consent transactions: a consent page opened before the migration must be restarted from ChatGPT. The adapter is pinned to the provider 1.2.4 transaction-key and cookie-validation contract. Missing/mismatched browser cookies are still rejected; an accepted transaction is consumed atomically and cannot be replayed.
## World catalog (0.5)

The standalone /player page now searches worldwide by station name, country, language and genre via the read-only, rate-limited /catalog metadata endpoint. No default radio station is selected. radio_search renders the same picker in an MCP-capable host; radio_play without a stream opens search. Audio remains client-local, with explicit Play and Stop controls. Unknown stream origins open the standalone browser player because widget CSP is intentionally restricted. HTTP-only sources may not be playable. No server audio proxy and no remote device playback.
