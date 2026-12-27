import test from 'node:test';
import assert from 'node:assert/strict';
const worker='https://world-radio-mcp.rolyanov-viktor.workers.dev';
const request=(url,options={})=>fetch(url,{redirect:'manual',signal:AbortSignal.timeout(30000),...options});
test('new Cloudflare World Radio player opens worldwide catalog without selecting a station',async()=>{
 const r=await request(worker+'/player');assert.equal(r.status,200);
 const html=await r.text();assert.match(html,/world-radio-player/);assert.match(html,/id="searchForm"/);assert.match(html,/id="play" disabled/);
 assert.match(html,/0\.5\.0/);
});
test('live world catalog searches different countries without fetching their audio',async()=>{
 const countries=['Japan','France','Brazil'];
 const results=await Promise.all(countries.map(async country=>{
  const r=await request(worker+'/catalog?'+new URLSearchParams({country,limit:'3'}));
  assert.equal(r.status,200,'catalog status for '+country);
  const data=await r.json();assert.ok(data.stations.length>0,'no stations for '+country);
  assert.ok(data.stations.some(s=>s.country.toLowerCase()===country.toLowerCase()),'matching country not found');
  assert.ok(data.stations.length<=3);
  assert.equal(data.playerUrl,worker+'/player');
  console.log(country+' — '+data.stations.map(s=>String(s.name).replace(/[\r\n]/g,' ').slice(0,100)).join(' | '));
  return data.stations.length;
 }));
 assert.equal(results.length,3);
});
test('live public catalog validates requests and cannot proxy arbitrary stream URLs',async()=>{
 assert.equal((await request(worker+'/catalog?url=https://example.com/stream')).status,400);
 assert.equal((await request(worker+'/catalog?limit=999')).status,400);
 assert.equal((await request(worker+'/catalog',{method:'POST'})).status,405);
});
