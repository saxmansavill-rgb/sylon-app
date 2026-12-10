import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import pg from 'pg';

const databaseURL=process.env.SYLON_TEST_DATABASE_URL;
// A remote database (such as staging, about 170 ms a query from South Africa) needs far longer than a local one.
const remoteDatabase=!!databaseURL&&!/@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(databaseURL);
async function launch(directory,namespace){
 const child=spawn(process.execPath,['src/server.mjs'],{env:{...process.env,PORT:'0',SYLON_MODE:'pilot',SYLON_PUBLIC_ORIGIN:'',SYLON_DATA_DIR:directory,DATABASE_URL:databaseURL,SYLON_DATABASE_NAMESPACE:namespace,SYLON_DATABASE_LOCAL_TEST:'1',SYLON_PILOT_ADMIN_TOKEN:'test-operator-code-that-is-long-enough',SYLON_SECRET_KEY:'test-encryption-key-that-is-long-enough'},stdio:['ignore','pipe','pipe']});
 let errors='';child.stderr.on('data',c=>errors+=c);
 const lines=createInterface({input:child.stdout});
 const address=await Promise.race([once(lines,'line').then(([line])=>line.split(' · ')[1]),once(child,'exit').then(([code])=>{throw new Error('Server startup '+code+': '+errors);})]);
 return {address,async stop(){const stopped=once(child,'exit');child.kill('SIGTERM');await stopped;}};
}
test('two signed-in clients share PostgreSQL records and protected media after the hosted filesystem is lost', {skip:!databaseURL,timeout:remoteDatabase?300000:25000},async()=>{
 const namespace='pilot_'+randomUUID().replaceAll('-','');const directory=await mkdtemp(join(tmpdir(),'sylon-pg-http-'));let server;
 const password='Fictional password123';const operator={Authorization:'Bearer test-operator-code-that-is-long-enough'};
 try{
  server=await launch(directory,namespace);
  const call=async(path,method='GET',body,headers={},expected=200)=>{
    const response=await fetch(server.address+'/api/'+path,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...headers},body:body?JSON.stringify(body):undefined});
    assert.equal(response.status,expected,await response.clone().text());return response;
  };
  assert.equal((await (await call('server')).json()).storage,'postgres');
  await call('setup','POST',{email:'owner@example.test',name:'Owner',agencyName:'Fictional agency',password},{},403);
  const boot=await call('setup','POST',{email:'owner@example.test',name:'Owner',agencyName:'Fictional agency',password},operator,201);
  const ownerInfo=await boot.json();const owner={Cookie:boot.headers.get('set-cookie').split(';')[0],'X-Sylon-Workspace':ownerInfo.workspace.id};
  await call('setup','POST',{email:'again@example.test',name:'Again',agencyName:'Again',password},operator,409);
  const invite=await (await call('agency/invites','POST',{email:'agent@example.test'},owner,201)).json();
  const accepted=await call('session/accept-invite','POST',{token:invite.token,name:'Agent',password});
  const info=await accepted.json();const agent={Cookie:accepted.headers.get('set-cookie').split(';')[0],'X-Sylon-Workspace':info.workspace.id};
  const otherInvite=await (await call('pilot/invites','POST',{email:'other@example.test'},operator,201)).json();
  const otherAccepted=await call('session/accept-invite','POST',{token:otherInvite.token,name:'Other',password});const otherInfo=await otherAccepted.json();
  const other={Cookie:otherAccepted.headers.get('set-cookie').split(';')[0],'X-Sylon-Workspace':otherInfo.workspace.id};
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6N2sAAAAASUVORK5CYII=','base64');
  const created=await (await call('listings','POST',{title:'Shared fixture',area:'Cape Town',price:1230000,status:'Active',photo:{contentType:'image/png',dataBase64:png.toString('base64')}},owner,201)).json();
  const listing=created.listings[0];assert.equal((await (await call('workspace','GET',undefined,agent)).json()).listings[0].title,'Shared fixture');
  const person=await (await call('people','POST',{name:'PDF contact',ownerId:info.account.id},owner,201)).json();
  const deal=await (await call('deals','POST',{title:'Shared PDF deal',contactId:person.id},agent)).json();
  const pdf=Buffer.from('%PDF-1.4\nFictional shared file\n%%EOF');
  const uploaded=await (await call('deals/'+deal.id+'/documents','POST',{name:'fixture.pdf',content:pdf.toString('base64')},agent,201)).json();
  const pdfPath='deals/'+deal.id+'/documents/'+uploaded.document.id;
  assert.deepEqual(Buffer.from(await (await call(pdfPath,'GET',undefined,owner)).arrayBuffer()),pdf);
  await call(pdfPath,'GET',undefined,other,404);await call('assistant/hosted-connection','GET',undefined,agent,403);
  await call('assistant/hosted-connection','POST',{action:'limits',monthlyBudgetUsd:1,dailyLimit:10},agent,403);
  await call('assistant/hosted-connection','POST',{action:'limits',monthlyBudgetUsd:1,dailyLimit:10},owner);
  const photoBefore=await fetch(server.address+listing.photo.url,{headers:agent});assert.equal(photoBefore.status,200);assert.deepEqual(Buffer.from(await photoBefore.arrayBuffer()),png);
  const forbiddenPhoto=await fetch(server.address+listing.photo.url,{headers:other});assert.equal(forbiddenPhoto.status,404);
  await server.stop();server=undefined;await rm(directory,{recursive:true,force:true});
  server=await launch(directory,namespace);
  assert.equal((await (await call('workspace','GET',undefined,agent)).json()).listings[0].title,'Shared fixture');
  assert.deepEqual(Buffer.from(await (await call(pdfPath,'GET',undefined,agent)).arrayBuffer()),pdf);
  assert.deepEqual(Buffer.from(await (await fetch(server.address+listing.photo.url,{headers:owner})).arrayBuffer()),png);
  const offline=await (await call('assistant','POST',{question:'Summarise the fixture'},owner)).json();assert.equal(offline.mode,'disconnected');
 }finally{if(server)await server.stop();const pool=new pg.Pool({connectionString:databaseURL});await pool.query('DELETE FROM sylon_private.blobs WHERE namespace=$1',[namespace]);for(const table of ['state','store_meta','records'])await pool.query(`DELETE FROM sylon_private.${table} WHERE namespace=$1`,[namespace]);await pool.end();await rm(directory,{recursive:true,force:true});}
});
