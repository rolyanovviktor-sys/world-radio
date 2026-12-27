import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {chromium} from 'playwright-core';
const base='https://world-radio-mcp.rolyanov-viktor.workers.dev';
const callback='https://chatgpt.com/connector_platform_oauth_redirect';
test('real Chrome stores and sends the live OAuth browser cookie on a form POST',{timeout:45000},async()=>{
 const registration=await fetch(base+'/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_name:'World Radio Chromium cookie check',redirect_uris:[callback],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']}),signal:AbortSignal.timeout(15000)});
 assert.ok([200,201].includes(registration.status),'DCR status '+registration.status);
 const {client_id}=await registration.json();assert.ok(client_id);
 const verifier=randomBytes(32).toString('base64url');
 const state=randomBytes(16).toString('base64url');
 const url=base+'/authorize?'+new URLSearchParams({response_type:'code',client_id,redirect_uri:callback,scope:'mcp:read',state,resource:base+'/mcp',code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try{
  const context=await browser.newContext();
  const page=await context.newPage();
  let callbackObserved=false;
  await context.route(callback+'**',async route=>{
   const returned=new URL(route.request().url());
   callbackObserved=returned.searchParams.get('error')==='access_denied'&&returned.searchParams.get('state')===state;
   await route.fulfill({contentType:'text/html',body:'Consent denial received'});
  });
  const result=await page.goto(url);
  assert.equal(result.status(),200);
  const cookies=await context.cookies(base);
  assert.ok(cookies.some(c=>c.secure&&c.httpOnly&&c.sameSite==='Lax'&&c.path==='/'),'secure HttpOnly browser cookie not stored');
  await page.locator('button[value="deny"]').click();
  await page.waitForURL(u=>u.origin+u.pathname===callback,{timeout:15000});
  assert.equal(callbackObserved,true,'form POST did not return OAuth access_denied');
 }finally{await browser.close();}
});
