# World Radio MCP

Cloudflare Worker for Streamable HTTP MCP. Native audio playback is not implemented.

## OAuth for ChatGPT

- MCP endpoint: `https://<worker-host>/mcp`.
- OAuth 2.1 authorization-code flow with S256 PKCE, dynamic client registration and refresh tokens. Only supported ChatGPT HTTPS callback URLs are allowed.
- Use the existing `OAUTH_KV` KV binding. The owner login secret is `OAUTH_LOGIN_SECRET` (optional) or the existing `MCP_AUTH_TOKEN`. It must be a high-entropy secret of at least 32 characters. Enter it **only on the Worker authorization page**, never send it to the MCP endpoint, GitHub or chat. Static Bearer authentication is not supported on the deployed entry point.
- `OAUTH_RESOURCE_URL` optionally pins the exact HTTPS MCP URL (recommended for a single production hostname). No trailing slash.
- `/health` returns readiness; `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource/mcp` expose discovery.
- Access tokens expire in one hour, refresh tokens in 30 days. The provider uses Cloudflare KV, which is eventually consistent; isolate-local login throttling is best effort, not a distributed rate limit. Do not rely on it as the sole control against brute force; use a random owner secret.
- Existing static-token clients must reconnect through OAuth. No automatic migration of old tokens.

## Testing

`npm install`, `npm test`, `npm run test:node`. GitHub Actions additionally builds with Wrangler dry-run and starts a local Worker with a test-only secret and local KV to execute `node --test test/oauth.integration.mjs`. No production credentials are used. A successful local integration run does not verify a live Cloudflare deployment or a ChatGPT connector session.
