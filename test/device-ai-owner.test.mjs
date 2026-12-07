import test from 'node:test';
import assert from 'node:assert/strict';
import {deviceAIOwner} from '../desktop/device-ai.mjs';

function deferred() { let resolve; const promise=new Promise(done=>{resolve=done;});return {promise,resolve}; }

test('closing retains exclusive settings ownership until all pending writes settle',async()=>{
 const write=deferred();let opens=0,closes=0;
 const owner=deviceAIOwner(async()=>{opens++;return {async close(){closes++;await write.promise;},cancel(){}};});
 const first=await owner.get();assert.equal(await owner.get(),first);assert.equal(opens,1);
 const closing=owner.close();assert.equal(owner.close(),closing);
 assert.throws(()=>owner.get(),error=>error.status===409);assert.equal(opens,1);
 write.resolve();await closing;
 assert.notEqual(await owner.get(),first);assert.equal(opens,2);assert.equal(closes,1);
 await owner.close();
});

test('a mode switch also waits for an owner that is still opening',async()=>{
 const opening=deferred(),writing=deferred();let closes=0;
 const owner=deviceAIOwner(()=>opening.promise);
 const pending=owner.get();const closing=owner.close();
 assert.throws(()=>owner.get(),error=>error.status===409);
 opening.resolve({cancel(){},async close(){closes++;await writing.promise;}});await pending;
 assert.throws(()=>owner.get(),error=>error.status===409);assert.equal(closes,1);
 writing.resolve();await closing;
});
