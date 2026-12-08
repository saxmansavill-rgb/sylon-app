import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openWorkspaces} from '../src/workspaces.mjs';
import {waitForBackgroundWork} from '../src/background-work.mjs';
import {databaseStorage} from '../src/postgres-storage.mjs';

test('backend drain waits for recovered sender work and its final persistence',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'sylon-recovered-work-'));
 let release;const sending=new Promise(resolve=>{release=resolve;});
 try{
  const workspaces=await openWorkspaces(directory,{SYLON_MODE:'demo'},{whatsappFactory:({store})=>({status:{configured:true},async recover(){await sending;await store.update(state=>{state.recoveryPersisted=true;});}})});
  assert.equal(workspaces.backgroundWork.size,1);
  let leaseReleased=false;
  const handoff=waitForBackgroundWork({work:workspaces.backgroundWork}).then(()=>{leaseReleased=true;});
  await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(leaseReleased,false,'recovered send must retain the writer lease');
  release();await handoff;
  assert.equal(workspaces.local.store.snapshot().recoveryPersisted,true);
  assert.equal(workspaces.backgroundWork.size,0);
  assert.equal(leaseReleased,true);
 }finally{release();await rm(directory,{recursive:true,force:true});}
});

test('bounded drain refuses to release while tracked work is still active',async()=>{
 await assert.rejects(waitForBackgroundWork({work:new Set([Promise.resolve()]),timeout:1}),error=>error.status===409);
});

test('managed teams cannot use the operator AI key through assistant configuration or legacy WhatsApp',{skip:!process.env.SYLON_TEST_DATABASE_URL},async()=>{
 const directory=await mkdtemp(join(tmpdir(),'sylon-team-credentials-'));let database;const originalFetch=globalThis.fetch;let requests=0,legacyBrain;
 globalThis.fetch=async()=>{requests++;throw new Error('A managed team must not send with an operator credential.');};
 try{
  const workspaces=await openWorkspaces(directory,{SYLON_MODE:'pilot',SYLON_TEAM_ONBOARDING:'1',SYLON_PUBLIC_ORIGIN:'https://sylon.example.test',
   SYLON_SECRET_KEY:'test-encryption-secret-at-least32characters',SYLON_PILOT_ADMIN_TOKEN:'test-operator-token-at-least32characters',
   SYLON_DATABASE_LOCAL_TEST:'1',OPENAI_API_KEY:'sk-operator-secret-must-never-reach-team'},
   {whatsappFactory:({brain})=>{legacyBrain=brain;return {status:{configured:false}};}});
  const owner=await workspaces.accounts.bootstrap({email:'owner@example.test',name:'Owner',agencyName:'Managed team',password:'Fictional password123'});
  workspaces.setTeamResolver(()=>({connectionString:process.env.SYLON_TEST_DATABASE_URL}));
  const context=await workspaces.get(owner.info.workspace.id);database=databaseStorage(join(directory,'pilot','workspaces',owner.info.workspace.id)).database;
  assert.equal(legacyBrain,null);assert.equal(context.brain,null);
  assert.equal(context.hostedAI.inspect().hasKey,false,'a managed team starts without a key and never inherits the operator key');
  assert.equal(requests,0);
 }finally{
  globalThis.fetch=originalFetch;
  if(database){for(const table of ['state','store_meta','records'])await database.query(`DELETE FROM sylon_private.${table} WHERE namespace=$1`,[database.namespace]);await database.close();}
  await rm(directory,{recursive:true,force:true});
 }
});
