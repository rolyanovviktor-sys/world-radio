import test from 'node:test';
import assert from 'node:assert/strict';
const worker='https://world-radio-mcp.rolyanov-viktor.workers.dev';
const old='https://rolyanovviktor-sys.github.io/world-radio/';
const original='https://s35.derstream.net/radioluebeck-192.mp3';
const request=(url,options={})=>fetch(url,{redirect:'manual',signal:AbortSignal.timeout(10000),...options});
test('legacy web page responds and contains the old single-station player',async()=>{
 const r=await request(old);console.log('Legacy site HTTP '+r.status);assert.equal(r.status,200);
 const html=await r.text();assert.match(html,/Radio Lübeck/);assert.match(html,/radioPlayer/);
 console.log('Legacy website: hardcoded station, no MCP');
});
test('new Cloudflare player responds independently of old GitHub Pages',async()=>{
 const r=await request(worker+'/player');console.log('New player HTTP '+r.status);assert.equal(r.status,200);
 const html=await r.text();assert.match(html,/world-radio-player/);assert.match(html,/id="play" disabled/);
});
test('current Radio Browser catalog returns Radio Lübeck metadata without fetching any audio',async()=>{
 const mirrors=['https://de1.api.radio-browser.info','https://nl1.api.radio-browser.info','https://at1.api.radio-browser.info'];
 const checks=await Promise.all(mirrors.map(async mirror=>{
  try{
   const u=new URL('/json/stations/search',mirror);
   u.search=new URLSearchParams({name:'Radio Lübeck',limit:'10',hidebroken:'true'});
   const r=await request(u,{headers:{'Accept':'application/json','User-Agent':'WorldRadioMCP/0.4 owner-authorized metadata diagnostic'}});
   if(!r.ok){console.log(new URL(mirror).hostname+' HTTP '+r.status);return false;}
   const rows=await r.json();if(!Array.isArray(rows))return false;
   console.log(new URL(mirror).hostname+' HTTP 200; stations='+rows.length+'; original stream listed='+rows.some(x=>x.url_resolved===original||x.url===original)+'; catalog reports healthy='+rows.some(x=>x.lastcheckok===1));
   return rows.length>0;
  }catch(error){console.log(new URL(mirror).hostname+' '+error.name);return false;}
 }));
 assert.ok(checks.some(Boolean),'no mirror returned a matching station');
});
test('original configured stream HTTP HEAD (no audio read)',async()=>{
 try {
  const r=await request(original,{method:'HEAD'});
  console.log('Original stream HEAD HTTP '+r.status+' content-type='+(r.headers.get('content-type')||'none'));
  if(r.body)await r.body.cancel();
  // HEAD alone cannot prove decoding or sound. Some stream servers reject HEAD.
 }catch(error){console.log('Original stream HEAD unavailable: '+error.name);}
});
