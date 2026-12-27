import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { playerHtml } from "../src/player.js";

// A generated 4-second silent PCM diagnostic fixture, not a radio recording.
function wav() {
  const hz=16000, bytes=hz*4*2;
  const b=Buffer.alloc(44+bytes);
  b.write("RIFF",0);b.writeUInt32LE(36+bytes,4);b.write("WAVEfmt ",8);
  b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);
  b.writeUInt32LE(hz,24);b.writeUInt32LE(hz*2,28);b.writeUInt16LE(2,32);
  b.writeUInt16LE(16,34);b.write("data",36);b.writeUInt32LE(bytes,40);
  return b;
}
test("MCP iframe handshakes, waits for user action, plays local fixture, and stops", { timeout:45000 }, async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox"]});
  try {
    const context=await browser.newContext();
    const page=await context.newPage();
    let mediaRequests=0,unexpected=[];
    const fake="https://s35.derstream.net/ci-synthetic-fixture.wav";
    const source=wav();
    const hostHtml='<iframe id="widget" src="/widget"></iframe><script>window.addEventListener("message",e=>{if(e.source!==document.getElementById("widget").contentWindow)return;if(e.data?.method==="ui/initialize"){e.source.postMessage({jsonrpc:"2.0",id:e.data.id,result:{protocolVersion:"2026-01-26",hostInfo:{name:"test-host",version:"1"},hostCapabilities:{}}},"*")}if(e.data?.method==="ui/notifications/initialized"){e.source.postMessage({jsonrpc:"2.0",method:"ui/notifications/tool-result",params:{structuredContent:{selectedStation:{name:"Synthetic fixture",streamUrl:"'+fake+'"},playerUrl:"https://player.test/player"}}},"*")}})</script>';
    // Intercept EVERY request. Never contact an external radio server.
    await context.route("**/*",async route=>{
      const url=route.request().url();
      if(url==="https://player.test/")return route.fulfill({contentType:"text/html",body:hostHtml});
      if(url==="https://player.test/widget")return route.fulfill({contentType:"text/html",body:playerHtml(true)});
      if(url===fake){
        mediaRequests++;
        const range=route.request().headers().range;
        const match=/^bytes=(\d+)-(\d*)$/.exec(range||"");
        if(match){const start=Number(match[1]),end=Math.min(match[2]?Number(match[2]):source.length-1,source.length-1);return route.fulfill({status:206,headers:{"Content-Type":"audio/wav","Accept-Ranges":"bytes","Content-Range":"bytes "+start+"-"+end+"/"+source.length},body:source.subarray(start,end+1)});}
        return route.fulfill({status:200,headers:{"Content-Type":"audio/wav","Accept-Ranges":"bytes"},body:source});
      }
      if(url==="https://player.test/favicon.ico")return route.fulfill({status:204});
      unexpected.push(url);return route.abort();
    });
    await page.goto("https://player.test/");
    const frame=page.frames().find(f=>f.url()==="https://player.test/widget");
    assert.ok(frame);
    await frame.waitForFunction(()=>document.querySelector("#station").textContent==="Synthetic fixture");
    assert.equal(mediaRequests,0,"no network before Play");
    await frame.locator("#play").click();
    await frame.waitForFunction(()=>document.querySelector("#audio").currentTime>0.15,{},{timeout:12000});
    assert.ok(mediaRequests>0);
    assert.equal(await frame.locator("#status").textContent(),"Браузер воспроизводит поток");
    await frame.locator("#stop").click();
    assert.equal(await frame.locator("#audio").evaluate(a=>a.paused&&!a.hasAttribute("src")),true);
    assert.equal(await frame.locator("#status").textContent(),"Остановлено");
    await page.evaluate(()=>document.querySelector("iframe").contentWindow.postMessage({jsonrpc:"2.0",method:"ui/notifications/tool-result",params:{structuredContent:{selectedStation:{name:"Other source",streamUrl:"https://other.example/stream.wav"},playerUrl:"https://player.test/player"}}},"*"));
    await frame.waitForFunction(()=>document.querySelector("#station").textContent==="Other source");
    assert.equal(await frame.locator("#play").isDisabled(),true);
    assert.equal(await frame.locator("#external").isVisible(),true);
    assert.deepEqual(unexpected,[]);
  } finally {await browser.close();}
});

test("standalone world player filters metadata, selects a non-default station and plays an intercepted synthetic WAV",{timeout:45000},async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||"/usr/bin/google-chrome",headless:true,args:["--no-sandbox"]});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),page=await context.newPage();
  const errors=[];page.on("pageerror",error=>errors.push(String(error)));
  const fake="https://global-radio.example/authorized-fixture.wav";const source=wav();
  let requests=0,soundRequests=0,unexpected=[];
  await context.route("**/*",async route=>{
   const url=new URL(route.request().url());
   if(url.href==="https://player.test/player")return route.fulfill({contentType:"text/html",body:playerHtml(false)});
   if(url.origin==="https://player.test"&&url.pathname==="/catalog"){
    requests++;assert.equal(url.searchParams.has("query"),false);
    const country=url.searchParams.get("country");assert.ok(country===null||country==="JP");
    const name=country==="JP"?"Japan synthetic fixture":"Worldwide synthetic fixture";
    return route.fulfill({contentType:"application/json",body:JSON.stringify({stations:[{name,country:country==="JP"?"Japan":"France",language:"Japanese",codec:"WAV",streamUrl:fake}],count:1,playerUrl:"https://player.test/player"})});
   }
   if(url.origin==="https://player.test"&&url.pathname==="/radio-command"){
    assert.equal(route.request().method(),"POST");assert.equal(route.request().postDataJSON().request,"Включи рок радио");
    const station={name:"Rock synthetic fixture",country:"Japan",streamUrl:fake,codec:"WAV"};
    return route.fulfill({contentType:"application/json",body:JSON.stringify({selectedStation:station,message:"Выбрана радиостанция: Rock synthetic fixture.",playerUrl:"https://player.test/player",playbackStarted:false})});
   }
   if(url.href===fake){soundRequests++;const range=route.request().headers().range;const m=/^bytes=(\d+)-(\d*)$/.exec(range||"");
    if(m){let start=Number(m[1]),end=Math.min(m[2]?Number(m[2]):source.length-1,source.length-1);return route.fulfill({status:206,headers:{"Content-Type":"audio/wav","Accept-Ranges":"bytes","Content-Range":"bytes "+start+"-"+end+"/"+source.length},body:source.subarray(start,end+1)});}
    return route.fulfill({status:200,contentType:"audio/wav",body:source});
   }
   if(url.href==="https://player.test/favicon.ico")return route.fulfill({status:204});
   unexpected.push(url.hostname);return route.abort();
  });
  await page.goto("https://player.test/player");
  await page.getByText("Worldwide synthetic fixture",{exact:true}).waitFor();
  assert.equal(await page.locator("#play").isDisabled(),true);assert.equal(soundRequests,0);assert.equal(requests,1);
  assert.equal(await page.locator("#query").isVisible(),false);
  assert.ok(await page.locator("#country option").count()>240);
  assert.equal(await page.locator("#random").isEnabled(),true);
  await page.locator("#random").click();assert.equal(await page.locator("#station").textContent(),"Worldwide synthetic fixture");assert.equal(soundRequests,0);
  await page.locator("#country").selectOption("JP");await page.locator("#search").click();
  await page.getByText("Japan synthetic fixture",{exact:true}).waitFor();
  await page.locator(".station-result").first().click();assert.equal(await page.locator("#station").textContent(),"Japan synthetic fixture");
  assert.equal(soundRequests,0,"selection must not auto-load audio");
  await page.locator("#play").click();
  await page.waitForFunction(()=>document.querySelector("#audio").currentTime>0.15,{},{timeout:12000});
  assert.ok(soundRequests>0);await page.locator("#stop").click();
  assert.equal(await page.locator("#audio").evaluate(a=>a.paused&&!a.hasAttribute("src")),true);await page.locator("#command").fill("Включи рок радио");
  await page.locator("#commandButton").click();await page.waitForFunction(()=>document.querySelector("#station").textContent==="Rock synthetic fixture");
  await page.waitForFunction(()=>document.querySelector("#audio").currentTime>0.15,{},{timeout:12000});
  assert.match(await page.locator("#commandStatus").textContent(),/Rock synthetic fixture/);
  await page.locator("#stop").click();
  assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 }finally{await browser.close();}
});
