import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {googleDesktopSignIn} from '../desktop/google-login.mjs';
const token=()=>randomBytes(32).toString('base64url');
const origin='https://sylon.example.test';

test('desktop Google requires same-device loopback proof and keeps its verifier native',async()=>{
 const flowId=token(),localProof=token(),session=token(),inviteToken=token();let challenge,verifier,browser,cookie,port,exchanges=0;
 const result=await googleDesktopSignIn({origin,inviteToken,openBrowser:async url=>{
  browser=url;
  const wrong=await fetch('http://127.0.0.1:'+port+'/sylon-google-callback?flowId='+token()+'&localProof='+localProof);assert.equal(wrong.status,400);assert.equal(exchanges,0);
  const returned=await fetch('http://127.0.0.1:'+port+'/sylon-google-callback?flowId='+flowId+'&localProof='+localProof);assert.equal(returned.status,200);
 },saveSession:async value=>{cookie=value;},fetchResponse:async(url,options)=>{
  assert.equal(options.redirect,'error');const data=JSON.parse(options.body);
  if(url.endsWith('/start')){challenge=data.challenge;port=data.returnPort;assert(Number.isInteger(port)&&port>0);assert.equal(data.inviteToken,inviteToken);assert.equal(data.verifier,undefined);return Response.json({flowId,startUrl:origin+'/api/auth/google/start?desktop='+flowId,expiresAt:new Date(Date.now()+60000).toISOString()},{status:201});}
  exchanges++;verifier=data.verifier;assert.equal(data.flowId,flowId);assert.equal(data.localProof,localProof);
  return Response.json({account:{name:'Fixture'}},{headers:{'Set-Cookie':'sylon_session='+session+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200; Secure'}});
 }});
 assert.deepEqual(result,{signedIn:true});assert.equal(browser,origin+'/api/auth/google/start?desktop='+flowId);assert.equal(exchanges,1);
 assert.equal(createHash('sha256').update(verifier).digest('base64url'),challenge);assert.deepEqual(cookie,{value:session,seconds:43200});
 await assert.rejects(fetch('http://127.0.0.1:'+port+'/sylon-google-callback'),'loopback listener must close after completion');
});

test('browser OAuth success without a local callback cannot authorize the native app',async()=>{
 const controller=new AbortController();const flowId=token();let exchanges=0,port;
 await assert.rejects(googleDesktopSignIn({origin,signal:controller.signal,openBrowser:async()=>{await new Promise(resolve=>setTimeout(resolve,30));assert.equal(exchanges,0);controller.abort();},saveSession:()=>assert.fail('must not save without local proof'),fetchResponse:async(url,options)=>{
  if(!url.endsWith('/start')){exchanges++;assert.fail('must not exchange without local proof');}
  port=JSON.parse(options.body).returnPort;return Response.json({flowId,startUrl:origin+'/api/auth/google/start?desktop='+flowId,expiresAt:new Date(Date.now()+60000).toISOString()});
 }}),/cancelled/);
 await assert.rejects(fetch('http://127.0.0.1:'+port+'/'),'cancel must close listener');
});

test('desktop Google refuses another origin and insecure completion cookies',async()=>{
 const flowId=token();
 await assert.rejects(googleDesktopSignIn({origin,fetchResponse:async()=>Response.json({flowId,startUrl:'https://attacker.example.test/api/auth/google/start?desktop='+flowId,expiresAt:new Date(Date.now()+60000).toISOString()}),openBrowser:()=>assert.fail('must not open'),saveSession:()=>assert.fail('must not save')}),/invalid browser handoff/);
 let port;
 await assert.rejects(googleDesktopSignIn({origin,fetchResponse:async(url,options)=>{
  if(url.endsWith('/start')){port=JSON.parse(options.body).returnPort;return Response.json({flowId,startUrl:origin+'/api/auth/google/start?desktop='+flowId,expiresAt:new Date(Date.now()+60000).toISOString()});}
  return Response.json({},{headers:{'Set-Cookie':'sylon_session='+token()+'; Path=/; HttpOnly; SameSite=Strict'}});
 },openBrowser:async()=>{await fetch('http://127.0.0.1:'+port+'/sylon-google-callback?flowId='+flowId+'&localProof='+token());},saveSession:()=>assert.fail('must not save')}),/not secure/);
});

for (const [label, inviteToken] of [['undefined', undefined], ['null from an empty URL fragment', new URLSearchParams('').get('invite')]]) {
 test('desktop Google starts without an invitation: '+label, async()=>{
  const flowId=token(),localProof=token(),session=token();let port,opened=false,saved=false;
  const result=await googleDesktopSignIn({origin,inviteToken,fetchResponse:async(url,options)=>{
   const data=JSON.parse(options.body);
   if(url.endsWith('/start')){assert.equal(Object.hasOwn(data,'inviteToken'),false);port=data.returnPort;return Response.json({flowId,startUrl:origin+'/api/auth/google/start?desktop='+flowId,expiresAt:new Date(Date.now()+60000).toISOString()});}
   assert.equal(data.localProof,localProof);return Response.json({},{headers:{'Set-Cookie':'sylon_session='+session+'; Path=/; HttpOnly; SameSite=Strict; Secure'}});
  },openBrowser:async()=>{opened=true;const response=await fetch('http://127.0.0.1:'+port+'/sylon-google-callback?flowId='+flowId+'&localProof='+localProof);assert.equal(response.status,200);},saveSession:async()=>{saved=true;}});
  assert.deepEqual(result,{signedIn:true});assert(opened);assert(saved);
 });
}

test('present malformed invitation values cannot be coerced into a desktop Google token',async()=>{
 for(const inviteToken of ['',false,0,{},[],['A'.repeat(43)],'A'.repeat(42),'A'.repeat(44),'!'.repeat(43)]){
  await assert.rejects(googleDesktopSignIn({origin,inviteToken,fetchResponse:()=>assert.fail('invalid invitation must fail before a request'),openBrowser:()=>assert.fail('invalid invitation must not open a browser'),saveSession:()=>assert.fail('invalid invitation must not save a session')}),/invitation is invalid/);
 }
});
