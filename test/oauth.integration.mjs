import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

const base = process.env.TEST_MCP_BASE || 'http://127.0.0.1:8787';
const resource = base + '/mcp';
const secret = 'ci-only-owner-secret-0123456789-abcdef';
const callback = 'https://chatgpt.com/connector_platform_oauth_redirect';
const scope = 'mcp:read';
const request = (path, opts = {}) => fetch(base + path, { redirect: 'manual', ...opts });
const rpc = (token, method = 'ping', params) => request('/mcp', {
  method: 'POST',
  headers: {'Content-Type':'application/json', Accept:'application/json, text/event-stream', ...(token ? {Authorization:'Bearer '+token}: {})},
  body: JSON.stringify({jsonrpc:'2.0', id:1, method, ...(params ? {params}: {})})
});
async function register(redirect = callback) {
  return request('/oauth/register', {method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({client_name:'World Radio CI', redirect_uris:[redirect], token_endpoint_auth_method:'none', grant_types:['authorization_code','refresh_token'], response_types:['code']})});
}
const verifier = () => randomBytes(32).toString('base64url');
function authorizeURL(client, v, method = 'S256', redirect = callback, target = resource) {
  return '/authorize?' + new URLSearchParams({response_type:'code',client_id:client,redirect_uri:redirect,
    scope,state:'ci-state',resource:target,code_challenge:createHash('sha256').update(v).digest('base64url'),code_challenge_method:method});
}
async function consentPage(client, v) {
  const page = await request(authorizeURL(client,v));
  assert.equal(page.status,200);
  const html = await page.text();
  const handle = html.match(/name="handle" value="([^"]+)"/)?.[1];
  assert.ok(handle,'consent transaction missing');
  const cookie = page.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ');
  assert.ok(cookie,'browser-bound cookie missing');
  return {handle,cookie,referrerPolicy:page.headers.get('referrer-policy')};
}
async function approve(page, password = secret, cookie = page.cookie) {
  return request('/authorize',{method:'POST',headers:{Origin:base,Cookie:cookie,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({handle:page.handle,decision:'approve',password})});
}
async function code(client,v) {
  const page = await consentPage(client,v);
  const res = await approve(page);
  assert.equal(res.status,302);
  const loc = new URL(res.headers.get('location'));
  assert.equal(loc.origin+loc.pathname,callback);
  assert.equal(loc.searchParams.get('state'),'ci-state');
  assert.ok(loc.searchParams.get('code'));
  return loc.searchParams.get('code');
}
function exchange(client, c, v, target = resource) {
  return request('/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:client,code:c,code_verifier:v,redirect_uri:callback,resource:target})});
}
test('OAuth discovery advertises exact MCP resource and S256',async()=>{
  const denied=await rpc();
  assert.equal(denied.status,401);
  assert.match(denied.headers.get('www-authenticate')||'',/resource_metadata=/);
  const meta=await request('/.well-known/oauth-protected-resource/mcp');
  assert.equal(meta.status,200);
  const m=await meta.json();assert.equal(m.resource,resource);
  assert.deepEqual(m.authorization_servers,[base]);
  const as=await request('/.well-known/oauth-authorization-server');
  assert.equal(as.status,200);
  const a=await as.json();assert.ok(a.code_challenge_methods_supported.includes('S256'));assert.ok(!a.code_challenge_methods_supported.includes('plain'));
  assert.equal(a.registration_endpoint,base+'/oauth/register');
});
test('static password and arbitrary Bearer cannot access protected MCP',async()=>{
  assert.equal((await rpc(secret)).status,401);
  assert.equal((await rpc('not-a-token')).status,401);
});
test('DCR rejects untrusted callback and accepts ChatGPT callback',async()=>{
  assert.equal((await register('https://untrusted.example/callback')).status,400);
  const res=await register();assert.equal(res.status,201);assert.ok((await res.json()).client_id);
});
test('OAuth diagnostics distinguish missing client, unknown client and unmatched redirect without reflecting inputs',async()=>{
  const missing=await request('/authorize');
  assert.equal(missing.status,400);
  assert.match(await missing.text(),/AUTH-GET-CLIENT-MISSING/);
  const invalid='unknown-client-'+randomBytes(12).toString('hex');
  const unknown=await request(authorizeURL(invalid,verifier()));
  assert.equal(unknown.status,400);
  const unknownBody=await unknown.text();
  assert.match(unknownBody,/AUTH-GET-CLIENT-UNKNOWN/);
  assert.ok(!unknownBody.includes(invalid));
  const {client_id:c}=await (await register()).json();
  const mismatched='https://untrusted.example/callback';
  const wrong=await request(authorizeURL(c,verifier(),'S256',mismatched));
  assert.equal(wrong.status,400);
  const wrongBody=await wrong.text();
  assert.match(wrongBody,/AUTH-GET-REDIRECT/);
  assert.ok(!wrongBody.includes(mismatched));
});
test('authorization rejects plain PKCE, wrong resource and wrong redirect',async()=>{
  const {client_id:c}=await (await register()).json();const v=verifier();
  for(const path of [authorizeURL(c,v,'plain'),authorizeURL(c,v,'S256','https://untrusted.example/callback'),authorizeURL(c,v,'S256',callback,'https://different.example/mcp')]){
    const res=await request(path);assert.ok(res.status===400||res.status===302);
    if(res.status===302){const loc=new URL(res.headers.get('location'));assert.equal(loc.origin+loc.pathname,callback);assert.ok(loc.searchParams.get('error'));assert.equal(loc.searchParams.get('code'),null);}
  }
});
test('consent needs correct owner secret and browser-bound transaction',async()=>{
  const {client_id:c}=await (await register()).json();
  assert.equal((await approve(await consentPage(c,verifier()),'incorrect')).status,401);
  const res=await approve(await consentPage(c,verifier()),secret,'');
  assert.equal(res.status,400);
  assert.match(await res.text(),/AUTH-POST-COOKIE-MISSING/);
});
test('OAuth diagnostics distinguish mismatched cookie from consumed transaction without reflecting secrets',async()=>{
  const {client_id:c}=await (await register()).json();
  const page=await consentPage(c,verifier());
  const wrong=await approve(page,secret,page.cookie.replace(/=.*/, '=invalid-binding'));
  assert.equal(wrong.status,400);
  const wrongBody=await wrong.text();
  assert.match(wrongBody,/AUTH-POST-COOKIE-MISMATCH/);
  assert.ok(!wrongBody.includes('invalid-binding'));
  assert.equal((await approve(page)).status,302);
  const replay=await approve(page);
  assert.equal(replay.status,400);
  const replayBody=await replay.text();
  assert.match(replayBody,/AUTH-POST-TRANSACTION/);
  assert.ok(!replayBody.includes(page.handle));
  assert.ok(!replayBody.includes(secret));
});
test('consent page preserves same-origin form Origin without exposing the OAuth query in Referer',async()=>{
  const {client_id:c}=await (await register()).json();
  const page=await consentPage(c,verifier());
  assert.equal(page.referrerPolicy,'strict-origin');
});
test('consent POST still rejects null, missing and cross-origin Origin even with a valid transaction',async()=>{
  const {client_id:c}=await (await register()).json();
  const page=await consentPage(c,verifier());
  for(const origin of ['null',undefined,'https://untrusted.example']){
    const res=await request('/authorize',{method:'POST',headers:{...(origin===undefined?{}:{Origin:origin}),Cookie:page.cookie,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({handle:page.handle,decision:'approve',password:secret})});
    assert.equal(res.status,403);
    assert.equal(await res.text(),'Forbidden origin');
  }
  assert.equal((await approve(page)).status,302);
});
test('real authorization code + S256 exchange, authorized tools, replay rejection and refresh',async()=>{
  const {client_id:c}=await (await register()).json();
  const v=verifier(), authCode=await code(c,v);
  const tokenRes=await exchange(c,authCode,v);
  assert.equal(tokenRes.status,200);
  const token=await tokenRes.json();assert.ok(token.access_token);assert.ok(token.refresh_token);
  const ping=await rpc(token.access_token);assert.equal(ping.status,200);assert.deepEqual((await ping.json()).result,{});
  const list=await rpc(token.access_token,'tools/list');assert.equal(list.status,200);
  assert.equal((await list.json()).result.tools.length,5);
  const status=await rpc(token.access_token,'tools/call',{name:'radio_status',arguments:{}});
  assert.equal((await status.json()).result.structuredContent.nativePlaybackConfirmed,false);
  const refresh=await request('/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',client_id:c,refresh_token:token.refresh_token,resource})});
  assert.equal(refresh.status,200);assert.equal((await rpc((await refresh.json()).access_token)).status,200);
  assert.equal((await exchange(c,authCode,v)).status,400);
});
test('authorization code cannot be exchanged with wrong verifier or resource',async()=>{
  const {client_id:c}=await (await register()).json();
  const v=verifier();assert.equal((await exchange(c,await code(c,v),verifier())).status,400);
  assert.equal((await exchange(c,await code(c,v),v,'https://different.example/mcp')).status,400);
});

test('standalone browser player is served with restrictive CSP and no autoplay',async()=>{
 const r=await request('/player');assert.equal(r.status,200);
 const html=await r.text();assert.match(html,/preload="none"/);assert.match(html,/id="play" disabled/);
 assert.match(r.headers.get('content-security-policy'),/media-src https:/);
 assert.match(r.headers.get('content-security-policy'),/frame-ancestors 'none'/);
});

test('concurrent consent submissions are atomically single-use',async()=>{
  const {client_id:c}=await (await register()).json();
  const page=await consentPage(c,verifier());
  const attempts=await Promise.all([approve(page),approve(page),approve(page)]);
  assert.deepEqual(attempts.map(r=>r.status).sort((a,b)=>a-b),[302,400,400]);
  for(const r of attempts.filter(r=>r.status===400))assert.match(await r.text(),/AUTH-POST-TRANSACTION/);
});

test('standalone player exposes the world catalog form and rejects invalid catalog requests',async()=>{
 const player=await request('/player');assert.equal(player.status,200);assert.match(await player.text(),/id="searchForm"/);
 assert.match(player.headers.get('content-security-policy'),/connect-src 'self'/);
 assert.equal((await request('/catalog?limit=999')).status,400);
 assert.equal((await request('/catalog',{method:'POST'})).status,405);
});
