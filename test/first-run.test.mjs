import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareTeamDatabaseURL, validateTeamDatabaseURL } from '../src/postgres-storage.mjs';
import { onboardingEmail } from '../src/onboarding-email.mjs';
import { createOnboardingMailer } from '../src/onboarding-mail.mjs';
const template='postgresql://postgres.fictional:[YOUR-PASSWORD]@aws-0-eu-west-1.pooler.supabase.com:5432/postgres';
test('separate database password safely replaces a Supabase placeholder without changing endpoints',()=>{
 for (const password of ['space #?/@&:% password','ordinary-private-password','[%abc]', '[YOUR-PASSWORD]']) {
  const uri=prepareTeamDatabaseURL(template,password),url=new URL(validateTeamDatabaseURL(uri));
  assert.equal(decodeURIComponent(url.password),password);
  assert.equal(url.hostname,'aws-0-eu-west-1.pooler.supabase.com');assert.equal(url.username,'postgres.fictional');assert.equal(url.port,'5432');
 }
 const complete=template.replace('[YOUR-PASSWORD]','already-encoded%23password');
 assert.equal(prepareTeamDatabaseURL(complete),complete);
});
test('database setup gives actionable failures without echoing secrets or loosening the host/port/TLS policy',()=>{
 const secret='never-display-this-private-value';
 const cases=[['psql "'+template+'"',undefined,/Copy only the URI/],['DATABASE_URL='+template,undefined,/Copy only the URI/],['not-a-url',undefined,/Copy only the URI/],[template,undefined,/Enter the database password/],[template.replace('[YOUR-PASSWORD]','bad%password'),undefined,/not encoded correctly/]];
 for(const [input,password,expected] of cases)assert.throws(()=>prepareTeamDatabaseURL(input,password),expected);
 for(const [input,expected] of [[template.replace('aws-0-eu-west-1.pooler.supabase.com','db.fictional.supabase.co'),/Direct connection is selected/],[template.replace(':5432',':6543'),/transaction pooler/],[template.replace('aws-0-eu-west-1.pooler.supabase.com','127.0.0.1'),/session pooler/],[template+'?sslmode=disable',/verified TLS/],[template+'?sslrootcert=/private/file',/extra connection/]]) {
  assert.throws(()=>validateTeamDatabaseURL(prepareTeamDatabaseURL(input,secret)),e=>expected.test(e.message)&&!e.message.includes(secret));
 }
});
test('branded account email escapes user text, embeds its real logo and keeps proof in one HTTPS action',()=>{
 const email=onboardingEmail({heading:'Verify <script>',greeting:'Hi <img src=x>',body:'Team & agency',action:'Verify email',href:'https://sylon.example.test/#verify=fictional',footer:'24 hours'});
 assert(email.html.includes('&lt;script&gt;'));assert(!email.html.includes('<script>'));assert(email.html.includes('cid:sylon-brand'));assert(!email.html.match(/<img[^>]+https:/));assert(email.html.includes('Verify email'));
 assert(email.attachments[0].content.length>100);assert.equal(email.attachments[0].cid,'sylon-brand');
 assert.throws(()=>onboardingEmail({heading:'x',href:'http://untrusted.test'}));
});
test('Gmail sends multipart HTML plus plaintext and embedded CID logo without any remote asset requests',async()=>{
 const email=onboardingEmail({heading:'Verify your email.',greeting:'Hi Fictional',body:'Choose a password.',action:'Verify email',href:'https://sylon.example.test/#verify=fictional',footer:'24 hours'});
 let raw;const calls=[];
 const mail=createOnboardingMailer({env:{SYLON_GMAIL_CLIENT_ID:'test',SYLON_GMAIL_CLIENT_SECRET:'private-test-only',SYLON_GMAIL_REFRESH_TOKEN:'private-refresh'},fetchResponse:async(url,options)=>{
  calls.push(url);
  if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'test-token',expires_in:3600,scope:'https://www.googleapis.com/auth/gmail.send'});
  if(url==='https://openidconnect.googleapis.com/v1/userinfo')return Response.json({email_verified:true,email:'sylonsystems@gmail.com'});
  assert.equal(url,'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');raw=Buffer.from(JSON.parse(options.body).raw,'base64url').toString();return Response.json({id:'fictional-id'});
 }});
 await mail.send({to:'fictional@example.test',subject:'Verify your email',text:'Plain fallback https://sylon.example.test/#verify=fictional',...email,id:'test-first-run'});
 assert.match(raw,/multipart\/alternative/);assert.match(raw,/text\/plain/);assert.match(raw,/text\/html/);assert.match(raw,/Content-ID: <sylon-brand>/);assert(!raw.includes('private-test-only'));assert.equal(calls.length,3);
});
