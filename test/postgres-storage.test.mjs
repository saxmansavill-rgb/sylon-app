import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeDatabase,prepareSchema,validateTeamDatabaseURL } from '../src/postgres-storage.mjs';
import { openJsonStore } from '../src/store.mjs';
import { readBlob,writeBlob } from '../src/blob-storage.mjs';
import { spawn } from 'node:child_process';
import pg from 'pg';

const url=process.env.SYLON_TEST_DATABASE_URL;
const wipe=async(db,namespace=db.namespace)=>{for(const table of ['blobs','state','store_meta','records'])await db.query(`DELETE FROM sylon_private.${table} WHERE namespace=$1`,[namespace]);};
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
    for(const database of opened){await wipe(database);await database.close();}
  }
});
test('a database opens while a backup is still reading its tables',{skip:!url},async()=>{
  const reader=new pg.Client({connectionString:url}),starting=new pg.Client({connectionString:url,statement_timeout:4000});
  await reader.connect();await starting.connect();
  try{
    await prepareSchema(starting);
    await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    for(const table of ['blobs','state','store_meta','records'])await reader.query('SELECT 1 FROM sylon_private.'+table+' LIMIT 1');
    await prepareSchema(starting);
  }finally{await reader.query('ROLLBACK').catch(()=>{});await reader.end();await starting.end();}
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
    for(const table of ['state','blobs','store_meta','records']){
      const relation=await db.query("SELECT relrowsecurity FROM pg_class WHERE oid=$1::regclass",['sylon_private.'+table]);
      assert.equal(relation.rows[0].relrowsecurity,true,table);
    }
    await db.close();db=await initializeDatabase(options);
    const reopened=await openJsonStore(directory,'workspace',()=>({count:99}));
    assert.equal(reopened.snapshot().count,20);
    assert.deepEqual(await readBlob(directory+'/documents',id),bytes);
    await db.query("UPDATE sylon_private.store_meta SET version=version+1 WHERE namespace=$1",[namespace]);
    await assert.rejects(reopened.update(state=>{state.count++;}),error=>error.status===409);
  }finally{await wipe(db,namespace);await db.close();}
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

test('Postgres stores a workspace far beyond the old 8 MB single-row limit and writes only changed rows',{skip:!url,timeout:120000},async()=>{
 const id=randomUUID().replaceAll('-','');const options={directory:'/tmp/sylon-size-'+id,connectionString:url,namespace:'size_'+id,insecureLocal:true};
 let database=await initializeDatabase(options);
 try{
  const store=await openJsonStore(options.directory,'workspace',()=>({contacts:[],settings:{name:'Fictional'}}));
  const contacts=Array.from({length:20_000},(_,index)=>({id:'c'+index,name:'Fictional contact '+index,notes:'x'.repeat(500)}));
  assert(Buffer.byteLength(JSON.stringify({contacts}))>8*1024*1024);
  await store.update(state=>{state.contacts=contacts;});
  const before=(await database.query('SELECT now() AS at')).rows[0].at;
  await store.update(state=>{state.contacts[5].name='Renamed';state.contacts.unshift({id:'new',name:'Newest'});});
  const touched=await database.query('SELECT id FROM sylon_private.records WHERE namespace=$1 AND updated_at>$2 ORDER BY id',[options.namespace,before]);
  assert.deepEqual(touched.rows.map(row=>row.id),['c5','new']);
  await database.close();database=await initializeDatabase(options);
  const reopened=(await openJsonStore(options.directory,'workspace',()=>({contacts:['wrong seed']}))).snapshot();
  assert.equal(reopened.contacts.length,20_001);
  assert.deepEqual(reopened.contacts.slice(0,3).map(row=>row.id),['new','c0','c1']);
  assert.equal(reopened.contacts[6].name,'Renamed');
  assert.deepEqual(reopened.settings,{name:'Fictional'});
 }finally{await wipe(database);await database.close();}
});

test('a store saved by an earlier version converts to records once, keeps the old row as a backup and matches its counts',{skip:!url},async()=>{
 const id=randomUUID().replaceAll('-','');const options={directory:'/tmp/sylon-convert-'+id,connectionString:url,namespace:'convert_'+id,insecureLocal:true};
 let database=await initializeDatabase(options);
 try{
  const legacy={leads:[{id:'l2',name:'Second'},{id:'l1',name:'First'}],tags:['a','b'],rules:{round:true},notes:[{text:'no id'}]};
  await database.query('INSERT INTO sylon_private.state(namespace,name,value) VALUES($1,$2,$3::jsonb)',[options.namespace,'workspace',JSON.stringify(legacy)]);
  const store=await openJsonStore(options.directory,'workspace',()=>({leads:[]}),state=>{state.extra??=[];});
  assert.deepEqual(store.snapshot(),{...legacy,extra:[]});
  const counts=await database.query('SELECT collection,count(*)::int AS rows FROM sylon_private.records WHERE namespace=$1 GROUP BY collection ORDER BY collection',[options.namespace]);
  assert.deepEqual(counts.rows,[{collection:'leads',rows:2}]);
  const meta=await database.query('SELECT converted_at FROM sylon_private.store_meta WHERE namespace=$1',[options.namespace]);
  assert.ok(meta.rows[0].converted_at);
  await store.update(state=>{state.leads.push({id:'l3',name:'Third'});});
  const backup=await database.query('SELECT value FROM sylon_private.state WHERE namespace=$1',[options.namespace]);
  assert.deepEqual(backup.rows[0].value,legacy);
  await database.close();database=await initializeDatabase(options);
  const reopened=await openJsonStore(options.directory,'workspace',()=>({leads:[]}),state=>{state.extra??=[];});
  assert.deepEqual(reopened.snapshot().leads.map(row=>row.id),['l2','l1','l3']);
  const migrations=await database.query("SELECT id FROM sylon_private.migrations WHERE id='0001-records'");
  assert.equal(migrations.rowCount,1);
 }finally{await wipe(database);await database.close();}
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
  const rows=await central.query('SELECT namespace,name FROM sylon_private.store_meta WHERE namespace=ANY($1::text[]) ORDER BY namespace,name',[[central.namespace,team.namespace]]);
  assert.deepEqual(rows.rows,[{namespace:central.namespace,name:'pilot/accounts'},{namespace:team.namespace,name:'workspace'}]);
  assert.deepEqual(accounts.snapshot().names,['Central account']);
  assert.deepEqual(workspace.snapshot().names,['Shared team record']);
  const blobs=await central.query('SELECT namespace FROM sylon_private.blobs WHERE namespace=ANY($1::text[])',[[central.namespace,team.namespace]]);assert.deepEqual(blobs.rows,[{namespace:team.namespace}]);
 }finally{
  for(const db of [team,central]){await wipe(db);await db.close();}
 }
});
