import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {chromium} from 'playwright-core';
const base=process.env.TEST_MCP_BASE||'http://127.0.0.1:8787';
const callback='https://chatgpt.com/connector_platform_oauth_redirect';
const secret='ci-only-owner-secret-0123456789-abcdef';
const request=(path,options={})=>fetch(base+path,{redirect:'manual',...options});
test('real browser accepts and refuses OAuth consent, returns callback, exchanges code and lists tools',{timeout:60000},async()=>{
 const reg=await request('/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_name:'Browser CI',redirect_uris:[callback],token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']})});
 assert.ok([200,201].includes(reg.status));
 const {client_id}=await reg.json();
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--host-resolver-rules=MAP chatgpt.com ~NOTFOUND']});
 try{
  for(const decision of ['deny','approve']){
   // The runner uses a short-lived, self-signed loopback TLS certificate only.
   const context=await browser.newContext({ignoreHTTPSErrors:true});
   try{
    const verifier=randomBytes(32).toString('base64url'),state=randomBytes(16).toString('base64url');
    const page=await context.newPage();
    let returned;
    // Playwright routing may miss redirect destinations. Intercept the actual
    // redirected request with Chromium DevTools, and block external DNS as a safety net.
    const cdp=await context.newCDPSession(page);
    await cdp.send('Fetch.enable',{patterns:[{urlPattern:'https://chatgpt.com/*',requestStage:'Request'}]});
    let callbackMethod;
    const callbackCompleted=new Promise((resolve,reject)=>{
     cdp.on('Fetch.requestPaused',async event=>{
      try{
       returned=new URL(event.request.url);callbackMethod=event.request.method;
       await cdp.send('Fetch.fulfillRequest',{requestId:event.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'text/html'}],body:Buffer.from('Local callback intercepted').toString('base64')});
       resolve();
      }catch(error){reject(error);}
     });
    });
    page.on('console',message=>{if(/content security policy|form-action/i.test(message.text()))console.log('Browser CSP violation detected');});
    page.on('requestfailed',req=>{if(req.isNavigationRequest())console.log('Navigation request failed: '+(req.failure()?.errorText||'unknown'));});
    const url=base+'/authorize?'+new URLSearchParams({response_type:'code',client_id,redirect_uri:callback,scope:'mcp:read',state,resource:base+'/mcp',code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
    const response=await page.goto(url);
    assert.equal(response.status(),200);
    const csp=response.headers()['content-security-policy'];
    assert.ok(csp.includes("form-action 'self' "+callback),'exact callback missing from CSP');
    assert.ok((await context.cookies(base)).some(c=>c.secure&&c.httpOnly&&c.sameSite==='Lax'&&c.path==='/'),'browser cookie was not stored');
    if(decision==='approve')await page.locator('input[name=password]').fill(secret);
    const navigation=page.waitForURL(u=>u.origin+u.pathname===callback,{timeout:15000});
    await page.locator('button[value="'+decision+'"]').click({noWaitAfter:true});
    await Promise.all([navigation,callbackCompleted]);
    assert.ok(returned,'callback not observed');
    assert.equal(callbackMethod,'GET','authorization form must not forward owner key');
    assert.equal(returned.searchParams.get('state'),state);
    if(decision==='deny'){assert.equal(returned.searchParams.get('error'),'access_denied');continue;}
    const code=returned.searchParams.get('code');assert.ok(code);
    const tokenResponse=await request('/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id,code,redirect_uri:callback,code_verifier:verifier,resource:base+'/mcp'})});
    assert.equal(tokenResponse.status,200);
    const {access_token}=await tokenResponse.json();
    const rpc=await request('/mcp',{method:'POST',headers:{'Authorization':'Bearer '+access_token,'Content-Type':'application/json','Accept':'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});
    assert.equal(rpc.status,200);assert.equal((await rpc.json()).result.tools.length,5);
   }finally{await context.close();}
  }
 }finally{await browser.close();}
});
