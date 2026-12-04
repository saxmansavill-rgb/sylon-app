import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeDatabase } from '../src/postgres-storage.mjs';
import { openJsonStore } from '../src/store.mjs';
import { readBlob,writeBlob } from '../src/blob-storage.mjs';
import { spawn } from 'node:child_process';

const url=process.env.SYLON_TEST_DATABASE_URL;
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
});
