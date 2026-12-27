import { OAuthProvider, AuthorizationError } from '@cloudflare/workers-oauth-provider';
import { handleMcpRequest, handleCatalogRequest, isOriginAllowed, readBodyWithLimit, checkRateLimit, UPSTREAM_TIMEOUT_MS } from './index.js';

import { playerHtml } from './player.js';
import { consistentConsentKV } from './consent-store.js';
export { ConsentTransactionStore } from './consent-store.js';

const SCOPE = 'mcp:read';
const OWNER = 'world-radio-owner';
const SECRET_MIN = 32;
const escapeHtml = value => String(value).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const noStore = {'Cache-Control':'no-store','Pragma':'no-cache','Referrer-Policy':'no-referrer'};
function plain(message, status = 400) {
  return new Response(message,{status,headers:{...noStore,'Content-Type':'text/plain; charset=utf-8','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"}});
}
function loginSecret(env) {
  return (env.OAUTH_LOGIN_SECRET || env.MCP_AUTH_TOKEN || '').trim();
}
function allowedRedirect(value) {
  if(typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.origin === 'https://chatgpt.com' && url.href === value &&
      !url.username && !url.password && !url.search && !url.hash &&
      (url.pathname === '/connector_platform_oauth_redirect' || /^\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(url.pathname));
  } catch { return false; }
}
async function matchesSecret(actual, expected) {
  if (typeof actual !== 'string' || actual.length > 1024) return false;
  const encoder = new TextEncoder();
  const a = new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(actual)));
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(expected)));
  let diff = 0;
  for(let i=0;i<a.length;i++) diff |= a[i]^b[i];
  return diff === 0;
}
function consentHTML(details, handle) {
  return `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>World Radio — Авторизация</title><h1>Разрешить доступ к World Radio?</h1><p>Клиент: <strong>${escapeHtml(details.clientName)}</strong> (имя заявлено клиентом).<p>Адрес возврата: <strong>${escapeHtml(details.redirectHost)}</strong>.<p>Разрешение: ${escapeHtml(details.scope.join(', '))} — поиск станций и получение информации; управление нативным звуком не реализовано.</p><form method="post" action="/authorize" autocomplete="off"><input type="hidden" name="handle" value="${escapeHtml(handle)}"><p><label>Ключ владельца World Radio <input type="password" name="password" maxlength="1024" autocomplete="current-password"></label></p><button name="decision" value="approve">Разрешить</button> <button name="decision" value="deny">Отказать</button></form></html>`;
}

// Diagnostic labels are fixed, not a reflection of the provider's error description or request.
// Keep real OAuth error redirects unchanged, and do not expose credentials, identifiers or raw URLs.
function authorizationDiagnostic(error, method) {
  if(method==='GET') {
    switch(error.description) {
      case 'client_id is required': return 'AUTH-GET-CLIENT-MISSING: Client ID is missing.';
      case 'Invalid client_id': return 'AUTH-GET-CLIENT-UNKNOWN: Client ID was not found.';
      case 'Invalid redirect URI': return 'AUTH-GET-REDIRECT: Redirect URI was rejected.';
      case 'Authorization request was sent to an unconfigured endpoint': return 'AUTH-GET-ENDPOINT: Authorization endpoint was rejected.';
      default: return 'AUTH-GET-REJECTED: Authorization request was rejected.';
    }
  }
  switch(error.description) {
    case 'This authorization was not started in this browser; start again': return 'AUTH-POST-COOKIE-MISSING: Browser binding cookie is missing.';
    case 'This authorization belongs to a different browser session; start again': return 'AUTH-POST-COOKIE-MISMATCH: Browser binding cookie does not match.';
    case 'This authorization expired or was already used; start again': return 'AUTH-POST-TRANSACTION: Authorization transaction is missing, expired, used or unreadable.';
    case 'Missing transaction handle': return 'AUTH-POST-HANDLE: Transaction handle is missing.';
    case 'Approved scopes must be ones this server supports': return 'AUTH-POST-SCOPE: Approved scope was rejected.';
    case 'Invalid redirect URI': return 'AUTH-POST-REDIRECT: Redirect URI was rejected.';
    default: return 'AUTH-POST-REJECTED: Authorization consent was rejected.';
  }
}

async function authorize(request, env) {
  const oauth = env.OAUTH_PROVIDER;
  try {
    if(request.method === 'GET') {
      const auth = await oauth.parseAuthRequest(request);
      if(!allowedRedirect(auth.redirectUri)) return plain('Redirect URI not permitted');
      if(auth.codeChallengeMethod !== 'S256' || !auth.codeChallenge) return plain('S256 PKCE required');
      if(auth.scope.some(s=>s!==SCOPE)) return plain('Unsupported scope');
      if(!auth.scope.length) auth.scope=[SCOPE];
      const details = await oauth.describeConsent(auth);
      const tx = await oauth.beginConsent(auth);
      tx.headers.set('Content-Type','text/html; charset=utf-8');
      for(const [k,v] of Object.entries(noStore)) tx.headers.set(k,v);
      // HTML form POSTs under no-referrer send Origin: null; keep only the origin, not the OAuth query.
      tx.headers.set('Referrer-Policy','strict-origin');
      // Chromium also checks form-action on the OAuth cross-origin redirect.
      // Permit only the exact callback already validated above; no arbitrary form targets.
      tx.headers.set('Content-Security-Policy',"default-src 'none'; form-action 'self' "+auth.redirectUri+"; frame-ancestors 'none'; base-uri 'none'");
      tx.headers.set('X-Content-Type-Options','nosniff');
      return new Response(consentHTML(details,tx.handle),{headers:tx.headers});
    }
    if(request.method !== 'POST') return new Response(null,{status:405,headers:{Allow:'GET, POST',...noStore}});
    const origin = new URL(request.url).origin;
    if(request.headers.get('origin')!==origin) return plain('Forbidden origin',403);
    if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/x-www-form-urlencoded') return plain('Unsupported media type',415);
    let form;
    try { form = new URLSearchParams(await readBodyWithLimit(request,8192,5000)); }
    catch { return plain('Invalid form body',400); }
    const handle=form.get('handle') || '';
    if(!handle || form.getAll('handle').length!==1) return plain('Invalid consent request');
    const decision=form.get('decision');
    if(decision==='deny'){
      const denied=await oauth.denyConsent(request,handle);
      return new Response(null,{status:302,headers:denied.headers});
    }
    if(decision!=='approve') return plain('Invalid consent decision');
    // Best-effort isolate-local throttle; use a high-entropy secret, not a human password.
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    const rate = checkRateLimit(new Request(request.url,{headers:{'cf-connecting-ip':'oauth:'+ip}}),
      {RATE_LIMIT_MAX_REQUESTS:'12',RATE_LIMIT_WINDOW_MS:'60000'});
    if(!rate.allowed) return new Response('Try again later',{status:429,headers:{...noStore,'Retry-After':String(rate.retryAfterSec)}});
    if(form.getAll('password').length!==1 || !await matchesSecret(form.get('password'),loginSecret(env))) return plain('Invalid owner key; restart authorization',401);
    const approved=await oauth.approveConsent(request,handle,{scope:[SCOPE]});
    if(!allowedRedirect(approved.request.redirectUri) || approved.request.codeChallengeMethod!=='S256' || !approved.request.codeChallenge) return plain('Invalid authorization');
    const {redirectTo}=await oauth.completeAuthorization({request:approved.request,userId:OWNER,metadata:{},scope:[SCOPE],props:{userId:OWNER},revokeExistingGrants:false});
    approved.headers.set('Location',redirectTo);
    return new Response(null,{status:302,headers:approved.headers});
  } catch(error) {
    if(error instanceof AuthorizationError){
      if(request.method==='GET' && error.redirectTo) return new Response(null,{status:302,headers:{...noStore,Location:error.redirectTo}});
      return plain(authorizationDiagnostic(error,request.method)+' Start again from ChatGPT.',400);
    }
    throw error;
  }
}

function providerFor(resource) {
  const origin=new URL(resource).origin;
  const metadata=origin+'/.well-known/oauth-protected-resource/mcp';
  return new OAuthProvider({
    apiRoute:'/mcp',
    apiHandler:{async fetch(request,env,ctx){
      if(new URL(request.url).pathname!=='/mcp') return plain('Not found',404);
      // OAuthProvider validates existence, expiry and resource binding before dispatch.
      // Independently require the owner and the scope; do not let an old static token bypass OAuth.
      const auth=ctx.auth;
      if(!auth || auth.audience!==resource || auth.userId!==OWNER)
        return new Response(null,{status:401,headers:{...noStore,'WWW-Authenticate':`Bearer resource_metadata="${metadata}"`}});
      if(!auth.scope?.includes(SCOPE))
        return new Response(null,{status:403,headers:{...noStore,'WWW-Authenticate':`Bearer error="insufficient_scope", scope="${SCOPE}", resource_metadata="${metadata}"`}});
      const timeout=Number(env.UPSTREAM_TIMEOUT_MS);
      return handleMcpRequest(request,fetch,Number.isSafeInteger(timeout)&&timeout>0?timeout:UPSTREAM_TIMEOUT_MS,{...env,MCP_AUTH_TOKEN:undefined});
    }},
    defaultHandler:{async fetch(request,env){
      const path=new URL(request.url).pathname;
      if(path==='/authorize') return authorize(request,env);
      if(path==='/catalog') return handleCatalogRequest(request,fetch,env);
      if(path==='/player' && request.method==='GET') return new Response(playerHtml(false),{headers:{...noStore,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; media-src https:; frame-ancestors 'none'; base-uri 'none'",'X-Content-Type-Options':'nosniff'}});
      if(path==='/health' && request.method==='GET') return Response.json({ok:true,service:'world-radio-mcp',authentication:'oauth',endpoint:'/mcp'},{headers:noStore});
      return plain('Not found',404);
    }},
    authorizeEndpoint:'/authorize',
    tokenEndpoint:'/oauth/token',
    clientRegistrationEndpoint:'/oauth/register',
    scopesSupported:[SCOPE],
    requiredScopes:[SCOPE],
    resourceMetadata:{resource,authorization_servers:[origin],resource_name:'World Radio MCP'},
    accessTokenTTL:3600,
    refreshTokenTTL:2592000,
    clientRegistrationCallback({clientMetadata}){
      if(!Array.isArray(clientMetadata.redirect_uris) || !clientMetadata.redirect_uris.length || !clientMetadata.redirect_uris.every(allowedRedirect))
        return {code:'invalid_redirect_uri',description:'Only ChatGPT OAuth callback URLs are allowed',status:400};
    }
  });
}

export default {
  async fetch(request,env,ctx){
    if(!env?.OAUTH_KV || !env?.OAUTH_CONSENT || loginSecret(env).length<SECRET_MIN) return plain('Service unavailable: OAuth configuration incomplete',503);
    const url=new URL(request.url);
    const resource=env.OAUTH_RESOURCE_URL || url.origin+'/mcp';
    let canonical;
    try { canonical=new URL(resource); } catch { return plain('Invalid OAuth resource configuration',503); }
    if(canonical.origin!==url.origin || canonical.pathname!=='/mcp' || canonical.href!==resource || canonical.search || canonical.hash || canonical.username || canonical.password)
      return plain('Invalid OAuth resource configuration',503);
    if(url.pathname==='/mcp' && !isOriginAllowed(request,env)) return plain('Forbidden origin',403);
    if(url.pathname==='/mcp' && request.method==='OPTIONS'){
      return new Response(null,{status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, Accept, MCP-Protocol-Version, Authorization'}});
    }
    // Fresh env prevents OAuth helpers from another host being reused.
    return providerFor(resource).fetch(request,{...env,OAUTH_KV:consistentConsentKV(env.OAUTH_KV,env.OAUTH_CONSENT)},ctx);
  }
};
