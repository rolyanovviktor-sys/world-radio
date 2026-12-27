import test from 'node:test';
import assert from 'node:assert/strict';
const base='https://world-radio-mcp.rolyanov-viktor.workers.dev';
const request=(path,options={})=>fetch(base+path,{...options,redirect:'manual',signal:AbortSignal.timeout(15000)});
async function json(path) {
  const res=await request(path);
  if(res.status!==200) {
    const body=await res.text();
    const reason=body.includes('Service unavailable: OAuth configuration incomplete')?'Worker OAuth configuration incomplete (missing OAUTH_KV binding or owner key shorter than 32 characters)':body.includes('Invalid OAuth resource configuration')?'Worker OAuth resource configuration invalid':'Unknown response body; omitted for safety';
    console.log(path+' HTTP '+res.status+' — '+reason);
  }
  assert.equal(res.status,200,path);
  return res.json();
}
function rpc(token, origin) {
  return request('/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',...(token?{Authorization:'Bearer '+token}:{}),...(origin?{Origin:origin}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'})});
}
test('live Worker health reports OAuth',async()=>{
  const data=await json('/health');
  assert.equal(data.ok,true);assert.equal(data.authentication,'oauth');assert.equal(data.endpoint,'/mcp');
});
test('live OAuth server discovery advertises correct endpoints and S256',async()=>{
  const d=await json('/.well-known/oauth-authorization-server');
  assert.equal(d.issuer,base);
  assert.equal(d.authorization_endpoint,base+'/authorize');assert.equal(d.token_endpoint,base+'/oauth/token');
  assert.equal(d.registration_endpoint,base+'/oauth/register');
  assert.ok(d.code_challenge_methods_supported.includes('S256'));assert.ok(!d.code_challenge_methods_supported.includes('plain'));
});
test('live protected-resource metadata matches exact MCP endpoint',async()=>{
  const d=await json('/.well-known/oauth-protected-resource/mcp');
  assert.equal(d.resource,base+'/mcp');assert.ok(d.authorization_servers.includes(base));
});
test('live MCP challenges anonymous client with protected-resource metadata',async()=>{
  const r=await rpc();assert.equal(r.status,401);assert.ok(r.headers.get('www-authenticate')?.includes(base+'/.well-known/oauth-protected-resource/mcp'));
});
test('live MCP rejects arbitrary bearer token',async()=>{
  assert.equal((await rpc('invalid-smoke-test-token')).status,401);
});
test('live MCP rejects foreign Origin',async()=>{
  assert.equal((await rpc(undefined,'https://untrusted.example')).status,403);
});

test('live 0.5.0 world player is served without starting audio',async()=>{
  const r=await request('/player');
  assert.equal(r.status,200,'new browser player route must be live');
  assert.match(r.headers.get('content-type')||'',/text\/html/);
  const csp=r.headers.get('content-security-policy')||'';
  assert.match(csp,/media-src https:/);
  assert.match(csp,/frame-ancestors 'none'/);
  const html=await r.text();
  assert.match(html,/world-radio-player/);
  assert.match(html,/0\.5\.0/);
  assert.match(html,/preload="none"/);
  assert.match(html,/id="play" disabled/);
  assert.match(html,/id="searchForm"/);
});
test('MCP OPTIONS continues to permit Authorization without a bearer token',async()=>{
  const r=await request('/mcp',{method:'OPTIONS',headers:{'Access-Control-Request-Headers':'authorization,content-type'}});
  assert.equal(r.status,204);assert.match(r.headers.get('access-control-allow-headers')||'',/authorization/i);
});

test('live OAuth sends a browser binding cookie and accepts a same-browser consent refusal',async()=>{
  const {createHash,randomBytes}=await import('node:crypto');
  const callback='https://chatgpt.com/connector_platform_oauth_redirect';
  const reg=await request('/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_name:'World Radio owner-authorized cookie check',redirect_uris:[callback],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']})});
  assert.ok([200,201].includes(reg.status),'DCR status '+reg.status);
  const {client_id}=await reg.json();
  assert.ok(client_id);
  async function consent(){
    const verifier=randomBytes(32).toString('base64url');
    const page=await request('/authorize?'+new URLSearchParams({response_type:'code',client_id,redirect_uri:callback,scope:'mcp:read',state:randomBytes(16).toString('base64url'),resource:base+'/mcp',code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}));
    assert.equal(page.status,200,'authorization GET');
    const text=await page.text();
    const handle=text.match(/name="handle" value="([^"]+)"/)?.[1];
    assert.ok(handle);
    const cookies=page.headers.getSetCookie();
    assert.ok(cookies.length,'worker failed to emit Set-Cookie');
    const cookie=cookies.map(x=>x.split(';')[0]).join('; ');
    // Log attributes only, never cookie values, transaction IDs or response bodies.
    for(const entry of cookies)console.log('Cookie attributes: '+entry.split(';').slice(1).map(x=>x.trim()).join('; '));
    return {handle,cookie};
  }
  async function deny(p,sendCookie){
    return request('/authorize',{method:'POST',headers:{Origin:base,'Content-Type':'application/x-www-form-urlencoded',...(sendCookie?{Cookie:p.cookie}:{})},body:new URLSearchParams({handle:p.handle,decision:'deny'})});
  }
  const missing=await deny(await consent(),false);
  assert.equal(missing.status,400);
  assert.match(await missing.text(),/AUTH-POST-COOKIE-MISSING/);
  const valid=await deny(await consent(),true);
  assert.equal(valid.status,302,'consent refusal with browser binding');
  assert.equal(new URL(valid.headers.get('location')).searchParams.get('error'),'access_denied');
  const race=await consent();
  const replies=await Promise.all([deny(race,true),deny(race,true),deny(race,true)]);
  assert.deepEqual(replies.map(r=>r.status).sort((a,b)=>a-b),[302,400,400]);
});
