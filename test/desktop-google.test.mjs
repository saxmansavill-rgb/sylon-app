import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {googleDesktopSignIn} from '../desktop/google-login.mjs';
const token=()=>randomBytes(32).toString('base64url');

test('desktop Google handoff keeps its verifier native and installs only a verified same-origin HttpOnly session',async()=>{
 const origin='https://sylon.example.test';const flowId=token(),session=token(),inviteToken=token();let challenge,verifier,browser,cookie,calls=0;
 const result=await googleDesktopSignIn({origin,inviteToken,sleep:async()=>{},openBrowser:async url=>browser=url,saveSession:async value=>cookie=value,
  fetchResponse:async(url,options)=>{
   assert.equal(options.redirect,'error');const data=JSON.parse(options.body);
   if(url.endsWith('/start')){challenge=data.challenge;assert.equal(data.inviteToken,inviteToken);assert.equal(data.verifier,undefined);return Response.json({flowId,startUrl:origin+'/api/auth/google/start?desktop='+flowId,expiresAt:new Date(Date.now()+60000).toISOString()},{status:201});}
   verifier=data.verifier;assert.equal(data.flowId,flowId);if(calls++===0)return Response.json({pending:true},{status:202});
   return Response.json({account:{name:'Fixture'}},{headers:{'Set-Cookie':'sylon_session='+session+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200; Secure'}});
  }});
 assert.deepEqual(result,{signedIn:true});assert.equal(browser,origin+'/api/auth/google/start?desktop='+flowId);
 assert.equal(createHash('sha256').update(verifier).digest('base64url'),challenge);assert.deepEqual(cookie,{value:session,seconds:43200});
});

test('desktop Google handoff refuses another origin and insecure completion cookies',async()=>{
 const origin='https://sylon.example.test',flowId=token();
 const start=()=>Response.json({flowId,startUrl:'https://attacker.example.test/api/auth/google/start?desktop='+flowId,expiresAt:new Date(Date.now()+60000).toISOString()});
 await assert.rejects(googleDesktopSignIn({origin,fetchResponse:async()=>start(),openBrowser:()=>assert.fail('must not open'),saveSession:()=>assert.fail('must not save')}),/invalid browser handoff/);
 let calls=0;
 await assert.rejects(googleDesktopSignIn({origin,fetchResponse:async()=>++calls===1?Response.json({flowId,startUrl:origin+'/api/auth/google/start?desktop='+flowId,expiresAt:new Date(Date.now()+60000).toISOString()}):Response.json({},{headers:{'Set-Cookie':'sylon_session='+token()+'; Path=/; HttpOnly; SameSite=Strict'}}),openBrowser:async()=>{},saveSession:()=>assert.fail('must not save')}),/not secure/);
});
