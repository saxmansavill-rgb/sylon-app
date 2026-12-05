import test from 'node:test';
import assert from 'node:assert/strict';
import {devtoolsClient} from '../scripts/packaged-smoke.mjs';

class Socket extends EventTarget {
 sent=[];
 send(message){this.sent.push(JSON.parse(message));}
 message(data){this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(data)}));}
 close(){this.dispatchEvent(new Event('close'));}
}

test('packaged smoke matches out-of-order CDP responses and keeps diagnostic events separate',async()=>{
 const socket=new Socket();const events=[];
 const client=devtoolsClient(socket,{onEvent:event=>events.push(event)});
 const first=client.send('Runtime.enable');const second=client.send('Runtime.evaluate');
 socket.message({method:'Runtime.exceptionThrown',params:{text:'fixture exception'}});
 socket.message({id:socket.sent[1].id,result:{value:'second'}});
 socket.message({id:socket.sent[0].id,result:{value:'first'}});
 assert.deepEqual(await Promise.all([first,second]),[{value:'first'},{value:'second'}]);
 assert.equal(events[0].method,'Runtime.exceptionThrown');client.close();
});

test('packaged smoke names the failed CDP stage without increasing its timeout',async()=>{
 const socket=new Socket();const client=devtoolsClient(socket,{timeoutMilliseconds:10});
 await assert.rejects(client.send('Runtime.evaluate',{},'installed metadata request'),/installed metadata request timed out \(Runtime.evaluate, 10ms\)/);
 client.close();
});

test('packaged smoke rejects pending CDP commands immediately when the renderer disconnects',async()=>{
 const socket=new Socket();const client=devtoolsClient(socket);
 const check=assert.rejects(client.send('Runtime.evaluate'),/socket closed/);
 socket.close();await check;client.close();
});

test('packaged smoke reports CDP protocol errors with their stage',async()=>{
 const socket=new Socket();const client=devtoolsClient(socket);
 const check=assert.rejects(client.send('Runtime.evaluate',{},'workspace readiness'),/workspace readiness: Target closed/);
 socket.message({id:socket.sent[0].id,error:{message:'Target closed'}});
 await check;client.close();
});

test('packaged smoke fails malformed CDP replies instead of leaving commands pending',async()=>{
 const socket=new Socket();const client=devtoolsClient(socket);
 const check=assert.rejects(client.send('Runtime.evaluate'),/Invalid DevTools response/);
 socket.dispatchEvent(new MessageEvent('message',{data:'invalid'}));
 await check;client.close();
});
