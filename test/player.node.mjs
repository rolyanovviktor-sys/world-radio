import test from "node:test";
import assert from "node:assert/strict";
import {createPlaybackController, playerHtml, PLAYER_URI, playerLink} from "../src/player.js";
import {handleMcpRequest} from "../src/index.js";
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
