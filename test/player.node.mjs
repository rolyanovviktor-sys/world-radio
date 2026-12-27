import test from "node:test";
import assert from "node:assert/strict";
import {createPlaybackController, playerHtml, PLAYER_URI, playerLink} from "../src/player.js";
import {handleMcpRequest,handleCatalogRequest} from "../src/index.js";
function fakeAudio(){
 const handlers={};return {src:"",paused:true,error:null,addEventListener(n,f){handlers[n]=f},emit(n){handlers[n]?.()},pause(){this.paused=true},removeAttribute(){this.src=""},load(){},play(){this.paused=false;return Promise.resolve()}};
}
test("browser play starts only on command, confirms playing event, stop releases source",async()=>{
 const a=fakeAudio(),states=[],controller=createPlaybackController(a,s=>states.push(s),{setTimer:()=>0,clearTimer:()=>{}});
 assert.equal(a.src,"");controller.play("https://example.org/authorized.wav");assert.equal(a.paused,false);assert.equal(controller.getState(),"connecting");
 a.emit("playing");assert.equal(controller.getState(),"playing");a.emit("waiting");assert.equal(controller.getState(),"buffering");controller.stop();assert.equal(a.src,"");assert.equal(a.paused,true);a.emit("playing");assert.equal(controller.getState(),"stopped");
});
test("failed or stalled playback resets the resource",async()=>{
 const a=fakeAudio();let expire;const c=createPlaybackController(a,()=>{}, {setTimer:fn=>(expire=fn,1),clearTimer:()=>{}});
 a.play=()=>Promise.reject(new Error("blocked"));c.play("https://example.org/authorized.wav");await Promise.resolve();assert.equal(c.getState(),"error");assert.equal(a.src,"");
 a.play=()=>Promise.resolve();c.play("https://example.org/authorized.wav");expire();assert.equal(c.getState(),"timeout");assert.equal(a.src,"");
});
test("MCP advertises player resource and produces standalone link without fetching audio",async()=>{
 const rpc=async(method,params)=> (await (await handleMcpRequest(new Request("https://example.com/mcp",{method:"POST",headers:{"Content-Type":"application/json","Accept":"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})}),()=>{throw new Error("unexpected network fetch")})).json());
 const list=await rpc("tools/list");assert.equal(list.result.tools.find(t=>t.name==="radio_play")._meta.ui.resourceUri,PLAYER_URI);
 const resources=await rpc("resources/list");assert.equal(resources.result.resources[0].uri,PLAYER_URI);
 const html=await rpc("resources/read",{uri:PLAYER_URI});assert.match(html.result.contents[0].text,/id="audio"/);assert.match(html.result.contents[0].mimeType,/mcp-app/);
 assert.equal((await rpc("resources/read",{uri:"ui://invalid"})).error.code,-32002);
 const call=await rpc("tools/call",{name:"radio_play",arguments:{name:"Source",streamUrl:"https://example.org/authorized.wav"}});
 const data=call.result.structuredContent;assert.equal(data.status,"awaiting_user_play");assert.equal(data.playbackStarted,false);assert.equal(new URL(data.playerUrl).pathname,"/player");assert.equal(new URLSearchParams(new URL(data.playerUrl).hash.slice(1)).get("stream"),"https://example.org/authorized.wav");
 assert.match(playerHtml(false),/preload="none"/);
 assert.equal(new URL(playerLink("https://example.com",{name:"A & B",streamUrl:"https://example.org/a"})).origin,"https://example.com");
});

test("rendered browser script parses independently of the Worker bundle",()=>{
 const html=playerHtml(true);const script=html.match(/<script>([\s\S]*)<\/script>/)[1];
 assert.doesNotThrow(()=>new Function(script));
});

test("global catalog reads only metadata and respects country/language/genre without a default station",async()=>{
 const requested=[];
 const fixture=[{stationuuid:"fr1",name:"French fixture",country:"France",language:"French",tags:"jazz",codec:"MP3",bitrate:128,url_resolved:"https://example.org/a.wav"},{stationuuid:"jp1",name:"Japanese fixture",country:"Japan",language:"Japanese",tags:"jazz",codec:"AAC",bitrate:96,url_resolved:"https://example.com/b.wav"}];
 const fetchMock=async url=>{requested.push(new URL(url));return Response.json(fixture);};
 const result=await handleCatalogRequest(new Request("https://example.net/catalog?country=Japan&language=Japanese&tag=jazz&limit=2"),fetchMock);
 assert.equal(result.status,200);
 const data=await result.json();assert.equal(data.count,2);assert.equal(requested.length,1);
 assert.equal(requested[0].searchParams.get("country"),"Japan");assert.equal(requested[0].searchParams.get("language"),"Japanese");assert.equal(requested[0].searchParams.get("tag"),"jazz");
 assert.equal(new URL(data.stations[1].playerUrl).pathname,"/player");
 const invalid=await handleCatalogRequest(new Request("https://example.net/catalog?url=https://evil.example"),fetchMock);assert.equal(invalid.status,400);
 assert.equal((await handleCatalogRequest(new Request("https://example.net/catalog?limit=999"),fetchMock)).status,400);
 assert.equal(requested.length,1);
 const rpc=async(name,args)=>await (await handleMcpRequest(new Request("https://example.net/mcp",{method:"POST",headers:{"Content-Type":"application/json","Accept":"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})}),fetchMock)).json();
 const play=(await rpc("radio_play",{})).result.structuredContent;
 assert.equal(play.status,"choose_station");assert.equal(play.selectedStation,null);assert.equal(play.playerUrl,"https://example.net/player");
 assert.equal(requested.length,1,"opening picker must not fetch audio or catalog automatically");
 const search=(await rpc("radio_search",{country:"Japan"})).result.structuredContent;
 assert.equal(search.count,2);assert.equal(search.playerUrl,"https://example.net/player");
 assert.equal(new URL(search.stations[1].playerUrl).pathname,"/player");
});

 test("catalog supports ISO country selection without station name",async()=>{
 const requested=[];
 const response=await handleCatalogRequest(new Request("https://example.net/catalog?country=JP&limit=3",{headers:{"cf-connecting-ip":"iso-country-test"}}),async url=>{requested.push(new URL(url));return Response.json([{name:"Fixture",country:"Japan",url_resolved:"https://example.org/fixture"}]);});
 assert.equal(response.status,200);assert.equal(requested[0].searchParams.get("countrycode"),"JP");assert.equal(requested[0].searchParams.has("name"),false);assert.equal((await response.json()).stations[0].country,"Japan");
});
