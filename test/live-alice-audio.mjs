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

test("live World Radio opens real popular stations without name, filters country on mobile and never autoplays",{timeout:45000},async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox"]});
 try {
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const unexpected=[],errors=[];page.on("pageerror",error=>errors.push(String(error)));
  await page.route("**/*",route=>{const u=new URL(route.request().url());if(u.origin!==base){unexpected.push(u.hostname);return route.abort();}return route.continue();});
  const initial=page.waitForResponse(r=>new URL(r.url()).pathname==="/catalog"&&r.status()===200);
  await page.goto(base+"/player");
  const popular=await (await initial).json();assert.ok(popular.stations.length);
  await page.locator(".station-result").first().waitFor();assert.equal(await page.locator("#query").isVisible(),false);
  assert.ok(await page.locator("#country option").count()>240);assert.equal(await page.locator("#play").isDisabled(),true);
  assert.equal(await page.locator("#audio").evaluate(a=>a.hasAttribute("src")),false);
  await page.locator("#country").selectOption("JP");
  const filtered=page.waitForResponse(r=>new URL(r.url()).searchParams.get("country")==="JP"&&r.status()===200);
  await page.locator("#search").click();
  const data=await (await filtered).json();assert.ok(data.stations.some(s=>s.country==="Japan"));
  await page.locator(".station-result").filter({hasText:"Japan"}).first().waitFor();
  await page.locator(".station-result").filter({hasText:"Japan"}).first().click();
  assert.equal(await page.locator("#audio").evaluate(a=>a.hasAttribute("src")),false);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test("live public ChatGPT MCP accepts rock radio command and returns actual station name without fetching music",async()=>{
 const hello=await rpc("/radio/mcp","initialize",{protocolVersion:"2025-03-26"});
 assert.equal(hello.status,200);assert.equal((await hello.json()).result.serverInfo.name,"world-radio-public");
 const res=await rpc("/radio/mcp","tools/call",{name:"radio_play",arguments:{request:"Включи рок радио"}});
 assert.equal(res.status,200);const output=(await res.json()).result.structuredContent;
 assert.equal(output.criteria.tag,"rock");assert.ok(output.stationName);assert.equal(output.stationName,output.selectedStation.name);
 assert.equal(output.playbackStarted,false);assert.equal(output.nativePlaybackStarted,false);
 assert.ok(output.playerUrl.startsWith(base+"/player#"));assert.ok(output.selectedStation.streamUrl.startsWith("https:"));
 const available=await (await req("/catalog?tag=rock&limit=25")).json();
 if(available.stations.some(s=>s.streamUrl.startsWith("https:")&&!new URL(s.streamUrl).port&&s.tags.toLowerCase().split(",").map(t=>t.trim()).includes("rock")))assert.ok(output.selectedStation.tags.toLowerCase().split(",").map(t=>t.trim()).includes("rock"));
 console.log("Selected rock station: "+JSON.stringify({name:output.stationName,country:output.selectedStation.country,codec:output.selectedStation.codec,tags:output.selectedStation.tags,playerUrl:output.playerUrl}));
 const alice=await rpc("/alice/mcp","tools/call",{name:"radio_play",arguments:{request:"Включи джаз радио"}});
 assert.equal(alice.status,200);const jazz=(await alice.json()).result.structuredContent;
 assert.equal(jazz.criteria.tag,"jazz");assert.ok(jazz.stationName);assert.equal(jazz.playbackStarted,false);
 const web=await req("/radio-command",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({request:"Включи рок радио"})});
 assert.equal(web.status,200);const webResult=await web.json();assert.ok(webResult.stationName);assert.equal(webResult.playbackStarted,false);
});

test("Deployed World Radio 0.5.2 explicitly advertises anonymous public tools",{timeout:90000},async()=>{
 let hello;
 for(let i=0;i<24;i++){
   const r=await rpc("/radio/mcp","initialize",{protocolVersion:"2025-11-25"});
   if(r.status===200){hello=(await r.json()).result;if(hello?.serverInfo?.version==="0.5.2")break;}
   await new Promise(resolve=>setTimeout(resolve,2500));
 }
 assert.equal(hello?.serverInfo?.version,"0.5.2");
 const list=(await (await rpc("/radio/mcp","tools/list",{})).json()).result.tools;
 assert.equal(list.length,5);
 for(const tool of list){
  assert.deepEqual(tool._meta.securitySchemes,[{type:"noauth"}]);
  assert.equal(tool.annotations.readOnlyHint,true);
  assert.equal(tool.annotations.destructiveHint,false);
 }
 for(const path of ["/radio/mcp","/alice/mcp"]){
   const status=(await (await rpc(path,"tools/call",{name:"radio_status",arguments:{}})).json()).result.structuredContent;
   assert.equal(status.endpoint,path);assert.equal(status.authentication,"none");assert.equal(status.nativePlaybackConfirmed,false);
 }
 const protectedResponse=await rpc("/mcp","tools/list",{});assert.equal(protectedResponse.status,401);
});
