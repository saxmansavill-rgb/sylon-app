import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {request as httpRequest} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import pg from 'pg';

const databaseURL=process.env.SYLON_TEST_DATABASE_URL;
const operator='test-drain-operator-token-long-enough';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function launch(directory,namespace,wait=0){
 const child=spawn(process.execPath,['src/server.mjs'],{env:{...process.env,PORT:'0',SYLON_MODE:'pilot',SYLON_TEAM_ONBOARDING:'0',SYLON_PUBLIC_ORIGIN:'',SYLON_DATA_DIR:directory,DATABASE_URL:databaseURL,SYLON_DATABASE_NAMESPACE:namespace,SYLON_DATABASE_LOCAL_TEST:'1',SYLON_LEASE_WAIT_MS:String(wait),SYLON_PILOT_ADMIN_TOKEN:operator},stdio:['ignore','pipe','pipe']});
 let errors='';child.stderr.on('data',chunk=>errors+=chunk);
 const lines=createInterface({input:child.stdout});
 const address=await Promise.race([new Promise(resolve=>lines.on('line',line=>{if(line.startsWith('Sylon Systems · http'))resolve(line.split(' · ')[1]);})),once(child,'exit').then(([code])=>{throw new Error('Backend exited '+code+': '+errors);})]);
 return {child,address,async stop(){const done=once(child,'exit');child.kill('SIGTERM');await done;}};
}
test('operator drain rejects members, completes an in-flight write and hands the lease to a waiting new backend',{skip:!databaseURL,timeout:20000},async()=>{
 const namespace='drain_'+randomUUID().replaceAll('-','');const directory=await mkdtemp(join(tmpdir(),'sylon-drain-'));let old,next,starting,slow;
 try{
  old=await launch(directory,namespace);
  const bootstrap=await fetch(old.address+'/api/setup',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+operator},body:JSON.stringify({name:'Drain owner',email:'drain@example.test',agencyName:'Fictional drain agency',password:'Fictional drain password123'})});assert.equal(bootstrap.status,201);
  const info=await bootstrap.json();const cookie=bootstrap.headers.get('set-cookie').split(';')[0];
  const denied=await fetch(old.address+'/api/operator/drain',{method:'POST',headers:{Cookie:cookie}});assert.equal(denied.status,403);
  assert.equal((await fetch(old.address+'/api/server')).status,200);
  const healthy=await fetch(old.address+'/health');assert.equal(healthy.status,200);assert.equal((await healthy.json()).status,'ok');
  const body=JSON.stringify({title:'In-flight saved listing',area:'Cape Town',price:1000000,status:'Active'});
  const headers={'Content-Type':'application/json',Cookie:cookie,'X-Sylon-Workspace':info.workspace.id};
  let responseDone;
  const completed=new Promise((resolve,reject)=>{responseDone=resolve;slow=httpRequest(old.address+'/api/listings',{method:'POST',headers},response=>{response.resume();response.on('end',()=>resolve(response.statusCode));});slow.on('error',reject);});
  slow.flushHeaders();slow.write(body.slice(0,20));await pause(100);
  starting=launch(directory,namespace,5000);
  await pause(100);
  const handoff=fetch(old.address+'/api/operator/drain',{method:'POST',headers:{Authorization:'Bearer '+operator}});
  for(let i=0;i<30;i++){if((await fetch(old.address+'/api/server')).status===503)break;await pause(20);}
  assert.equal(await Promise.race([handoff.then(()=>false),pause(150).then(()=>true)]),true,'drain waits for the in-flight request');
  slow.end(body.slice(20));assert.equal(await completed,201);
  const drained=await handoff;assert.equal(drained.status,200);assert.deepEqual(await drained.json(),{drained:true});
  assert.equal(old.child.exitCode,null,'old drained process must not restart into the lease');
  assert.equal((await fetch(old.address+'/api/server')).status,503);
  const health=await fetch(old.address+'/health');assert.equal(health.status,503);assert.equal((await health.json()).status,'draining');
  next=await starting;starting=undefined;
  const restored=await fetch(next.address+'/api/workspace',{headers});assert.equal(restored.status,200);assert.equal((await restored.json()).listings[0].title,'In-flight saved listing');
 }finally{
  slow?.destroy();if(starting)next=await starting.catch(()=>null);if(next)await next.stop();if(old)await old.stop();
  const pool=new pg.Pool({connectionString:databaseURL});await pool.query('DELETE FROM sylon_private.blobs WHERE namespace=$1',[namespace]);for(const table of ['state','store_meta','records'])await pool.query(`DELETE FROM sylon_private.${table} WHERE namespace=$1`,[namespace]);await pool.end();await rm(directory,{recursive:true,force:true});
 }
});
