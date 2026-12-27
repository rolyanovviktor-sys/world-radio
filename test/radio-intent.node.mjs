import test from "node:test";
import assert from "node:assert/strict";
import {radioIntent} from "../src/radio-intent.js";
import {handlePublicRadio} from "../src/public-radio.js";
const base="https://radio.example.com";
const fixture=[{name:"HTTP fixture",country:"Germany",codec:"MP3",url_resolved:"http://example.org/a"},{name:"Mixed pop rock fixture",country:"Germany",codec:"MP3",url_resolved:"https://example.org/mixed",tags:"dance,pop rock"},{name:"Rock test station",country:"Germany",codec:"MP3",url_resolved:"https://example.org/b",tags:"rock"}];
const requests=[];
const upstream=async url=>{const u=new URL(url);requests.push(u);assert.match(u.hostname,/api\.radio-browser\.info$/);assert.match(u.pathname,/stations\/search$/);return Response.json(fixture);};
const call=async args=>{const r=await handlePublicRadio(new Request(base+"/alice/mcp",{method:"POST",headers:{"Content-Type":"application/json","cf-connecting-ip":"intent-rpc"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"radio_play",arguments:args}})}),{},upstream);return (await r.json()).result.structuredContent;};
test("Russian command maps genre, country and language without using words as station title",()=>{
 assert.deepEqual(radioIntent({request:"Включи рок радио"}),{tag:"rock",limit:25});
 assert.deepEqual(radioIntent({request:"Джаз из Германии на английском"}),{country:"DE",tag:"jazz",language:"english",limit:25});
 assert.deepEqual(radioIntent({request:"Включи радио"}),{limit:25});
 assert.deepEqual(radioIntent({request:"Включи радио NDR"}),{query:"ndr",limit:25});
});
test("Alice chooses a real catalog record with a browser-compatible HTTPS source and names it",async()=>{
 const p=await call({request:"Включи рок радио из Германии"});
 assert.equal(requests.at(-1).searchParams.get("tag"),"rock");assert.equal(requests.at(-1).searchParams.get("countrycode"),"DE");assert.equal(requests.at(-1).searchParams.has("name"),false);
 assert.equal(p.stationName,"Rock test station");assert.equal(p.selectedStation.streamUrl,"https://example.org/b");assert.match(p.message,/Rock test station/);
 assert.equal(p.nativePlaybackStarted,false);assert.equal(p.playbackStarted,false);assert.match(p.playerUrl,/\/player#/);
});
test("web command uses only metadata and rejects malformed/cross-origin requests",async()=>{
 const req=(data,origin=base)=>new Request(base+"/radio-command",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin,"cf-connecting-ip":"intent-web"},body:JSON.stringify(data)});
 const r=await handlePublicRadio(req({request:"Включи рок радио"}),{},upstream);assert.equal(r.status,200);assert.equal((await r.json()).stationName,"Rock test station");
 assert.equal((await handlePublicRadio(req({request:""}),{},upstream)).status,400);
 assert.equal((await handlePublicRadio(req({request:"рок"},"https://foreign.example.org"),{},upstream)).status,403);
 assert.equal((await handlePublicRadio(req({request:"рок"}),{},async()=>Response.json([]))).status,200);
 const empty=await handlePublicRadio(req({request:"рок"}),{},async()=>Response.json([]));assert.equal((await empty.json()).status,"no_matching_https_station");
});

test("public ChatGPT endpoint registers MCP widget without authorizing the protected route",async()=>{
 const rpc=(method,params)=>handlePublicRadio(new Request(base+"/radio/mcp",{method:"POST",headers:{Origin:"https://chatgpt.com","Content-Type":"application/json","cf-connecting-ip":"public-chatgpt"},body:JSON.stringify({jsonrpc:"2.0",id:2,method,params})}),{MCP_AUTH_TOKEN:"secret"},upstream);
 const hello=await rpc("initialize",{protocolVersion:"2025-03-26"});
 assert.equal(hello.status,200);assert.equal((await hello.json()).result.serverInfo.name,"world-radio-public");
 const result=await (await rpc("tools/list",{})).json();assert.ok(result.result.tools.find(t=>t.name==="radio_play")._meta.ui.resourceUri);
 assert.equal(await handlePublicRadio(new Request(base+"/mcp")),null);
 const chosen=(await (await rpc("tools/call",{name:"radio_play",arguments:{request:"рок радио"}})).json()).result.structuredContent;
 assert.equal(chosen.stationName,"Rock test station");assert.equal(chosen.playbackStarted,false);
});
