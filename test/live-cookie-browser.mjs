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
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--host-resolver-rules=MAP chatgpt.com ~NOTFOUND']});
 try{
  const context=await browser.newContext();
  const page=await context.newPage();
  const cdp=await context.newCDPSession(page);
  await cdp.send('Fetch.enable',{patterns:[{urlPattern:'https://chatgpt.com/*',requestStage:'Request'}]});
  let callbackObserved=false,callbackMethod;
  const callbackCompleted=new Promise((resolve,reject)=>{
   cdp.on('Fetch.requestPaused',async event=>{
    try{
     const target=new URL(event.request.url);
     let html='';
     if(target.origin+target.pathname===callback){
      callbackObserved=target.searchParams.get('error')==='access_denied'&&target.searchParams.get('state')===state;
      callbackMethod=event.request.method;
      html='Local callback intercepted';
     }else if(target.pathname==='/'){
      html='<a id="start" href="'+url.replaceAll('&','&amp;').replaceAll('"','&quot;')+'">Start consent</a>';
     }
     await cdp.send('Fetch.fulfillRequest',{requestId:event.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'text/html'}],body:Buffer.from(html).toString('base64')});
     if(target.origin+target.pathname===callback)resolve();
    }catch(error){reject(error);}
   });
  });
  // Simulate the real cross-origin navigation from ChatGPT without contacting it.
  await page.goto('https://chatgpt.com/');
  const consent=page.waitForResponse(r=>r.url().startsWith(base+'/authorize?')&&r.request().method()==='GET');
  await page.locator('#start').click();
  const result=await consent;
  assert.equal(result.status(),200);
  assert.ok(result.headers()['content-security-policy'].includes("form-action 'self' "+callback),'deployed CSP missing validated callback');
  const cookies=await context.cookies(base);
  assert.ok(cookies.some(c=>c.secure&&c.httpOnly&&c.sameSite==='Lax'&&c.path==='/'),'secure HttpOnly browser cookie not stored');
  const nav=page.waitForURL(u=>u.origin+u.pathname===callback,{timeout:15000});
  await page.locator('button[value="deny"]').click({noWaitAfter:true});
  await Promise.all([nav,callbackCompleted]);
  assert.equal(callbackObserved,true,'form POST did not return OAuth access_denied');
  assert.equal(callbackMethod,'GET','form must not forward owner key');
 }finally{await browser.close();}
});
