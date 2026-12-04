import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeDatabase,validateTeamDatabaseURL } from '../src/postgres-storage.mjs';
import { openJsonStore } from '../src/store.mjs';
import { readBlob,writeBlob } from '../src/blob-storage.mjs';
import { spawn } from 'node:child_process';

const url=process.env.SYLON_TEST_DATABASE_URL;
test('independent namespaces can initialize concurrently in one physical database',{skip:!url},async()=>{
  const id=randomUUID().replaceAll('-','');const opened=[];
  try{
    const settled=await Promise.allSettled(Array.from({length:6},async(_,index)=>{
      const database=await initializeDatabase({directory:'/tmp/sylon-schema-'+id+'-'+index,connectionString:url,namespace:'schema_'+id+'_'+index,insecureLocal:true});
      opened.push(database);return database;
    }));
    assert.deepEqual(settled.filter(result=>result.status==='rejected'),[]);
    assert.equal(opened.length,6);
    for(const database of opened)assert.equal((await openJsonStore(database.directory,'workspace',()=>({count:0}))).snapshot().count,0);
  }finally{
    for(const database of opened){await database.query('DELETE FROM sylon_private.state WHERE namespace=$1',[database.namespace]);await database.close();}
  }
});
test('Postgres retains state and media through restart, serializes writes, rejects another cached writer and protects the schema', {skip:!url},async()=>{
  const namespace='test_'+randomUUID().replaceAll('-','');
  const directory='/tmp/sylon-pg-'+namespace;
  const options={directory,connectionString:url,namespace,insecureLocal:true};
  let db=await initializeDatabase(options);
  try{
    const store=await openJsonStore(directory,'workspace',()=>({count:0}));
    await Promise.all(Array.from({length:20},()=>store.update(state=>{state.count++;})));
    assert.equal(store.snapshot().count,20);
    const id=randomUUID();const bytes=Buffer.from('%PDF-1.4\nfictional');
    await writeBlob(directory+'/documents',id,bytes);
    const child=spawn(process.execPath,['--input-type=module','-e',`import {initializeDatabase} from './src/postgres-storage.mjs';try{await initializeDatabase(JSON.parse(process.env.TEST_DB_OPTIONS));process.exit(9);}catch(error){if(!error.message.includes('Another Sylon server')){console.error(error.message);process.exit(8);}}`],{cwd:new URL('..',import.meta.url),env:{...process.env,TEST_DB_OPTIONS:JSON.stringify(options)},stdio:['ignore','pipe','pipe']});
    let errors='';child.stderr.on('data',chunk=>errors+=chunk);
    assert.equal(await new Promise(resolve=>child.on('exit',resolve)),0,errors);
    const relation=await db.query("SELECT relrowsecurity FROM pg_class WHERE oid='sylon_private.state'::regclass");
    assert.equal(relation.rows[0].relrowsecurity,true);
    await db.close();db=await initializeDatabase(options);
    const reopened=await openJsonStore(directory,'workspace',()=>({count:99}));
    assert.equal(reopened.snapshot().count,20);
    assert.deepEqual(await readBlob(directory+'/documents',id),bytes);
    await db.query("UPDATE sylon_private.state SET version=version+1 WHERE namespace=$1",[namespace]);
    await assert.rejects(reopened.update(state=>{state.count++;}),error=>error.status===409);
  }finally{await db.query('DELETE FROM sylon_private.blobs WHERE namespace=$1',[namespace]);await db.query('DELETE FROM sylon_private.state WHERE namespace=$1',[namespace]);await db.close();}
});

test('database URL refuses insecure hosted TLS and transaction pooler leases',async()=>{
  await assert.rejects(initializeDatabase({directory:'/tmp/not-opened',connectionString:'postgresql://u:p@db.example.com/test?sslmode=disable'}),/requires TLS/);
  await assert.rejects(initializeDatabase({directory:'/tmp/not-opened',connectionString:'postgresql://u:p@aws-0-test.pooler.supabase.com:6543/postgres'}),/session pooler/);
  await assert.rejects(initializeDatabase({directory:'/tmp/not-opened',connectionString:'postgresql://u:p@db.example.com/test?sslrootcert=/tmp/private-file'}),/extra database/);
  assert.throws(()=>validateTeamDatabaseURL('postgresql://u:p@127.0.0.1/postgres'),/session pooler/);
  assert.throws(()=>validateTeamDatabaseURL('postgresql://u:p@team.pooler.supabase.com:6543/postgres'),/session pooler/);
  assert.throws(()=>validateTeamDatabaseURL('postgresql://u:p@team.pooler.supabase.com:5432/postgres?sslkey=/tmp/secret'),/extra connection/);
  assert.equal(validateTeamDatabaseURL('postgresql://u:p@team.pooler.supabase.com:5432/postgres'),'postgresql://u:p@team.pooler.supabase.com:5432/postgres');
});

test('Postgres rejects snapshots whose stored JSONB representation exceeds the restart limit',{skip:!url},async()=>{
 const id=randomUUID().replaceAll('-','');const options={directory:'/tmp/sylon-size-'+id,connectionString:url,namespace:'size_'+id,insecureLocal:true};
 let database=await initializeDatabase(options);
 try{
  const store=await openJsonStore(options.directory,'workspace',()=>({rows:[]}));
  const rows=Array(500_000).fill({a:0,b:0});
  assert(Buffer.byteLength(JSON.stringify({rows}))<8*1024*1024);
  await assert.rejects(store.update(state=>{state.rows=rows;}),error=>error.status===413);
  assert.deepEqual(store.snapshot(),{rows:[]});
  await database.close();database=await initializeDatabase(options);
  assert.deepEqual((await openJsonStore(options.directory,'workspace',()=>({rows:['wrong seed']}))).snapshot(),{rows:[]});
 }finally{await database.query('DELETE FROM sylon_private.state WHERE namespace=$1',[database.namespace]);await database.close();}
});

test('per-team database registrations keep registry state central and route team records and blobs to the longest matching root',{skip:!url},async()=>{
 const id=randomUUID().replaceAll('-','');const root='/tmp/sylon-routing-'+id;
 const central=await initializeDatabase({directory:root,connectionString:url,namespace:'central_'+id,insecureLocal:true});
 const team=await initializeDatabase({directory:root+'/pilot/workspaces/team',connectionString:url,namespace:'team_'+id,insecureLocal:true});
 try{
  const accounts=await openJsonStore(root+'/pilot','accounts',()=>({names:['Central account']}));
  const workspace=await openJsonStore(root+'/pilot/workspaces/team','workspace',()=>({names:[]}));
  await workspace.update(state=>state.names.push('Shared team record'));
  const fileId=randomUUID();await writeBlob(root+'/pilot/workspaces/team/photos',fileId,Buffer.from('fixture'));
  const rows=await central.query('SELECT namespace,name FROM sylon_private.state WHERE namespace=ANY($1::text[]) ORDER BY namespace,name',[[central.namespace,team.namespace]]);
  assert.deepEqual(rows.rows,[{namespace:central.namespace,name:'pilot/accounts'},{namespace:team.namespace,name:'workspace'}]);
  assert.deepEqual(accounts.snapshot().names,['Central account']);
  assert.deepEqual(workspace.snapshot().names,['Shared team record']);
  const blobs=await central.query('SELECT namespace FROM sylon_private.blobs WHERE namespace=ANY($1::text[])',[[central.namespace,team.namespace]]);assert.deepEqual(blobs.rows,[{namespace:team.namespace}]);
 }finally{
  for(const db of [team,central]){await db.query('DELETE FROM sylon_private.blobs WHERE namespace=$1',[db.namespace]);await db.query('DELETE FROM sylon_private.state WHERE namespace=$1',[db.namespace]);await db.close();}
 }
});
