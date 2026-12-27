import test from "node:test";
import assert from "node:assert/strict";
import {chromium} from "playwright-core";
const base="https://world-radio-mcp.rolyanov-viktor.workers.dev";
const req=(path,opts={})=>fetch(base+path,{redirect:"manual",signal:AbortSignal.timeout(20000),...opts});
const rpc=(path,method,params)=>req(path,{method:"POST",headers:{"Content-Type":"application/json","Accept":"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});
test("Alice MCP client can initialize with no authorization; ChatGPT MCP remains protected", async()=>{
 const hello=await rpc("/alice/mcp","initialize",{protocolVersion:"2025-03-26"});
 assert.equal(hello.status,200);assert.equal(hello.headers.get("www-authenticate"),null);
 assert.equal((await hello.json()).result.serverInfo.name,"world-radio-alice");
 const list=await rpc("/alice/mcp","tools/list",{});
 assert.equal(list.status,200);assert.ok((await list.json()).result.tools.some(t=>t.name==="radio_search"));
 const protectedMcp=await rpc("/mcp","tools/list",{});assert.equal(protectedMcp.status,401);
});
test("Alice searches real world catalog and receives usable browser player links",async()=>{
 const found=await rpc("/alice/mcp","tools/call",{name:"radio_search",arguments:{country:"Japan",limit:3}});
 assert.equal(found.status,200);const payload=(await found.json()).result.structuredContent;
 assert.ok(payload.stations.length);assert.equal(payload.nativePlaybackConfirmed,false);
 assert.ok(payload.stations.some(s=>s.country==="Japan"));
 assert.ok(payload.stations.every(s=>s.playerUrl.startsWith(base+"/player")));
});
test("Live Worker serves original, non-silent diagnostic PCM; Chrome downloads and plays it through the real player", {timeout:45000}, async()=>{
 const head=await req("/diagnostic-tone.wav",{method:"HEAD"});
 assert.equal(head.status,200);assert.match(head.headers.get("content-type"),/audio\/wav/);
 assert.equal(Number(head.headers.get("content-length")),128044);
 const media=await req("/diagnostic-tone.wav");const data=new Uint8Array(await media.arrayBuffer());
 assert.equal(data.length,128044);assert.equal(new TextDecoder().decode(data.slice(0,4)),"RIFF");assert.ok(data.slice(100,3000).some(x=>x!==0));
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox"]});
 try {
  const page=await browser.newPage();let mediaRequests=0,unexpected=[];
  await page.route("**/*",route=>{const u=new URL(route.request().url());if(u.origin!==base){unexpected.push(u.hostname);return route.abort();}if(u.pathname==="/diagnostic-tone.wav")mediaRequests++;return route.continue();});
  const fragment=new URLSearchParams({name:"Original diagnostic tone",stream:base+"/diagnostic-tone.wav"});
  await page.goto(base+"/player#"+fragment);
  assert.equal(await page.locator("#play").isDisabled(),false);assert.equal(mediaRequests,0);
  await page.locator("#play").click();
  // Poll the media element through Playwright without eval-based waitForFunction (production CSP forbids eval).
  let observed=false;
  for(let i=0;i<60;i++){
    const state=await page.locator("#audio").evaluate(a=>({time:a.currentTime,paused:a.paused}));
    if(state.time>0.3&&!state.paused){observed=true;break;}
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  assert.ok(observed,"audio playback clock did not advance");
  assert.ok(mediaRequests>0);assert.equal(await page.locator("#status").textContent(),"Браузер воспроизводит поток");
  await page.locator("#stop").click();assert.equal(await page.locator("#audio").evaluate(a=>a.paused&&!a.hasAttribute("src")),true);
  assert.deepEqual(unexpected,[]);
 }finally{await browser.close();}
});
