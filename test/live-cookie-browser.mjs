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
  const submission=page.waitForResponse(response=>response.url().split('?')[0]===base+'/authorize'&&response.request().method()==='POST',{timeout:15000});
  await page.locator('button[value="deny"]').click({noWaitAfter:true});
  const response=await submission;
  const headers=await response.request().allHeaders();
  console.log('Browser consent POST: status='+response.status()+' cookies='+Boolean(headers.cookie)+' sameOrigin='+ (headers.origin===base));
  if(response.status()!==302){
   const body=await response.text();
   const diagnostic=body.match(/AUTH-(?:GET|POST)-[A-Z-]+/)?.[0]||'no-safe-diagnostic';
   console.log('Browser consent diagnostic: '+diagnostic);
  }
  assert.equal(response.status(),302,'consent POST status');
  const redirect=new URL(response.headers().location);
  assert.equal(redirect.origin+redirect.pathname,callback);
  assert.equal(redirect.searchParams.get('error'),'access_denied');
  assert.equal(redirect.searchParams.get('state'),state);
 }finally{await browser.close();}
});
