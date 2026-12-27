import test from "node:test";
import assert from "node:assert/strict";
import {handlePublicRadio,diagnosticWav} from "../src/public-radio.js";
const origin="https://radio.example.com";
const endpoint=origin+"/alice/mcp";
let requests=0;
const upstream=async url=>{
 requests++;
 const u=new URL(url);assert.ok(u.hostname.endsWith(".api.radio-browser.info"));assert.equal(u.pathname,"/json/stations/search");
 return Response.json([{name:"World test station",country:u.searchParams.get("country")||"Japan",url_resolved:"https://radio.example.org/fixture",language:"Japanese",codec:"MP3"}]);
};
const rpc=(method,params,ip="alice-test",originHeader)=>handlePublicRadio(new Request(endpoint,{method:"POST",headers:{"Content-Type":"application/json","Accept":"application/json, text/event-stream","cf-connecting-ip":ip,...(originHeader?{Origin:originHeader}:{})},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})}),{MCP_AUTH_TOKEN:"secret-not-used"},upstream);
test("Alice MCP initializes without OAuth, only ordinary text tools",async()=>{
 const initial=await rpc("initialize",{protocolVersion:"2025-03-26"});
 assert.equal(initial.status,200);assert.equal(initial.headers.get("www-authenticate"),null);
 const hello=(await initial.json()).result;assert.equal(hello.protocolVersion,"2025-03-26");assert.equal(hello.serverInfo.name,"world-radio-alice");assert.equal(hello.capabilities.resources,undefined);
 const list=(await (await rpc("tools/list",{})).json()).result.tools;
 assert.equal(list.length,5);assert.ok(list.every(t=>!t._meta&&t.annotations.readOnlyHint));
 assert.deepEqual((await (await rpc("resources/list",{})).json()).result.resources,[]);
});
test("Alice searches worldwide and gets honest public player link, no radio stream is fetched",async()=>{
 for(const country of ["Japan","France","Brazil"]){
  const res=await rpc("tools/call",{name:"radio_search",arguments:{country,limit:3}});
  const body=(await res.json()).result.structuredContent;
  assert.equal(body.stations[0].country,country);assert.ok(body.stations[0].playerUrl.startsWith(origin+"/player#"));
 }
 const before=requests;
 const p=(await (await rpc("tools/call",{name:"radio_play",arguments:{streamUrl:"https://radio.example.org/fixture",name:"World"}})).json()).result.structuredContent;
 assert.equal(p.playbackStarted,false);assert.equal(p.nativePlaybackConfirmed,false);assert.equal(requests,before);
});
test("Public route does not access protected OAuth and rejects hostile origins",async()=>{
 assert.equal(await handlePublicRadio(new Request(origin+"/mcp")),null);
 assert.equal(await handlePublicRadio(new Request(origin+"/oauth/token")),null);
 assert.equal((await rpc("tools/list",{},"origin-test","https://evil.example.com")).status,403);
 assert.equal((await rpc("tools/list",{},"origin-test","https://alice.yandex.ru")).status,200);
});
test("Anonymous RPC has an isolated bounded request rate",async()=>{
 for(let i=0;i<40;i++) assert.equal((await rpc("ping",{},"throttle-test")).status,200);
 assert.equal((await rpc("ping",{},"throttle-test")).status,429);
});
test("Diagnostic delivers non-silent original 440 Hz PCM and partial byte ranges",async()=>{
 const r=await handlePublicRadio(new Request(origin+"/diagnostic-tone.wav"));
 assert.equal(r.status,200);assert.equal(r.headers.get("content-type"),"audio/wav");
 const b=new Uint8Array(await r.arrayBuffer());assert.deepEqual(b,diagnosticWav());assert.equal(new TextDecoder().decode(b.slice(0,4)),"RIFF");assert.ok(b.slice(100,3000).some(x=>x!==0));
 const range=await handlePublicRadio(new Request(origin+"/diagnostic-tone.wav",{headers:{Range:"bytes=0-43"}}));assert.equal(range.status,206);assert.equal((await range.arrayBuffer()).byteLength,44);
 const page=await handlePublicRadio(new Request(origin+"/audio-check"));assert.equal(page.status,200);assert.match(await page.text(),/не радиоэфир/);
});

test("Public ChatGPT discovery declares no authentication and read-only tools", async()=>{
 const call=async(method,params)=>handlePublicRadio(new Request(origin+"/radio/mcp",{
  method:"POST",headers:{"Content-Type":"application/json","Accept":"application/json, text/event-stream","cf-connecting-ip":"public-metadata-test",Origin:"https://chatgpt.com"},
  body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})
 }),{MCP_AUTH_TOKEN:"secret-not-used"},upstream);
 const init=await call("initialize",{protocolVersion:"2025-11-25"});
 assert.equal(init.status,200);assert.equal(init.headers.get("www-authenticate"),null);
 assert.ok((await init.json()).result.capabilities.resources);
 const list=(await (await call("tools/list",{})).json()).result.tools;
 assert.equal(list.length,5);
 for(const tool of list){
  assert.deepEqual(tool._meta.securitySchemes,[{type:"noauth"}]);
  assert.equal(tool.annotations.readOnlyHint,true);
  assert.equal(tool.annotations.destructiveHint,false);
  assert.equal(typeof tool.annotations.openWorldHint,"boolean");
 }
 assert.ok(list.find(x=>x.name==="radio_play")._meta.ui.resourceUri);
 for(const name of ["radio_test","radio_status","radio_stop"]){
  const payload=(await (await call("tools/call",{name,arguments:{}})).json()).result.structuredContent;
  assert.equal(payload.endpoint,"/radio/mcp");assert.equal(payload.authentication,"none");
  assert.ok(payload.audioCheckUrl.endsWith("/audio-check"));
  assert.equal(payload.nativePlaybackConfirmed,false);
 }
});
test("Public Alice diagnostics return anonymous route, not protected endpoint",async()=>{
 const payload=(await (await rpc("tools/call",{name:"radio_test",arguments:{}},"alice-route")).json()).result.structuredContent;
 assert.equal(payload.endpoint,"/alice/mcp");assert.equal(payload.authentication,"none");
});
