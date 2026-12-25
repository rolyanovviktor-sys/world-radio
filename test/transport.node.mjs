import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{readBodyWithLimit,searchRadioBrowser} from '../src/index.js';
const env={MCP_AUTH_TOKEN:'test-secret'};
const url='https://example.com/mcp';
test('preflight permits authorization without bearer',async()=>{
 const r=await worker.fetch(new Request(url,{method:'OPTIONS',headers:{Origin:'https://example.com','Access-Control-Request-Headers':'authorization'}}),env);
 assert.equal(r.status,204);assert.match(r.headers.get('access-control-allow-headers'),/authorization/i);
});
test('unauthorized response has bearer challenge',async()=>{
 const r=await worker.fetch(new Request(url),env);assert.equal(r.status,401);assert.match(r.headers.get('www-authenticate')||'',/^Bearer/);
});
test('stalled request body times out',async()=>{
 const req=new Request(url,{method:'POST',body:new ReadableStream({}),duplex:'half'});
 await assert.rejects(Promise.race([readBodyWithLimit(req,100,20),new Promise((_,reject)=>setTimeout(()=>reject(new Error('watchdog')),150))]),/timed out/);
});
test('stalled upstream body times out',async()=>{
 await assert.rejects(Promise.race([searchRadioBrowser({},async()=>new Response(new ReadableStream({})),20),new Promise((_,reject)=>setTimeout(()=>reject(new Error('watchdog')),300))]),/timed out/);
});
