import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkServer,saveConnection,readConnection,serverOrigin } from '../desktop/connection.mjs';

test('online desktop connection validates server identity, exact HTTPS origin and only saves public connection settings',async()=>{
  for(const value of ['http://example.com','https://name:pass@example.com','https://example.com/path','https://example.com/?key=secret'])assert.throws(()=>serverOrigin(value));
  assert.equal(serverOrigin('https://agency.example.com/'),'https://agency.example.com');
  const good=()=>Promise.resolve(Response.json({product:'Sylon Systems',protocol:1,mode:'pilot',storage:'postgres',version:'2.1.0'}));
  const result=await checkServer('https://agency.example.com',{fetchResponse:good});assert.equal(result.origin,'https://agency.example.com');
  await assert.rejects(checkServer('https://agency.example.com',{fetchResponse:()=>Promise.resolve(Response.json({product:'Sylon Systems',protocol:1,mode:'demo',storage:'local'}))}),/not a shared/);
  const dir=await mkdtemp(join(tmpdir(),'sylon-connection-'));
  try{await saveConnection(dir,{mode:'online',origin:result.origin,apiKey:'must-not-save'});assert.deepEqual(await readConnection(dir),{mode:'online',origin:result.origin});await saveConnection(dir,{mode:'local'});assert.deepEqual(await readConnection(dir),{mode:'local'});}finally{await rm(dir,{recursive:true,force:true});}
});
