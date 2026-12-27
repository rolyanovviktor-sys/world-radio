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

test('live 0.4.0 player is served without starting audio',async()=>{
  const r=await request('/player');
  assert.equal(r.status,200,'new browser player route must be live');
  assert.match(r.headers.get('content-type')||'',/text\/html/);
  const csp=r.headers.get('content-security-policy')||'';
  assert.match(csp,/media-src https:/);
  assert.match(csp,/frame-ancestors 'none'/);
  const html=await r.text();
  assert.match(html,/world-radio-player/);
  assert.match(html,/0\.4\.0/);
  assert.match(html,/preload="none"/);
  assert.match(html,/id="play" disabled/);
});
test('MCP OPTIONS continues to permit Authorization without a bearer token',async()=>{
  const r=await request('/mcp',{method:'OPTIONS',headers:{'Access-Control-Request-Headers':'authorization,content-type'}});
  assert.equal(r.status,204);assert.match(r.headers.get('access-control-allow-headers')||'',/authorization/i);
});
