import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';

const executable=process.argv[2];if(!executable)throw new Error('Pass the installed executable path.');
const profile=await mkdtemp(join(tmpdir(),'sylon-installed-smoke-'));
await mkdir(join(profile,'workspace'));
await writeFile(join(profile,'workspace','workspace.json'),JSON.stringify({listings:[],conversations:[],whatsappThreads:[]}));
await writeFile(join(profile,'connection.json'),JSON.stringify({mode:'local'}));
const port=19221;
const child=spawn(executable,['--user-data-dir='+profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port='+port],{stdio:'ignore'});
let socket;
try{
 let target;
 for(let attempt=0;attempt<100;attempt++){
  if(child.exitCode!==null)throw new Error('Installed app exited before opening.');
  try{const pages=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();target=pages.find(page=>page.url.startsWith('sylon://workspace/'));if(target)break;}catch{}
  await new Promise(resolve=>setTimeout(resolve,250));
 }
 if(!target)throw new Error('The installed workspace did not open.');
 socket=new WebSocket(target.webSocketDebuggerUrl);await once(socket,'open');let id=0;const pending=new Map();
 socket.addEventListener('message',event=>{const data=JSON.parse(event.data);const task=pending.get(data.id);if(task){pending.delete(data.id);data.error?task.reject(new Error(data.error.message)):task.resolve(data.result);}});
 const evaluate=expression=>new Promise((resolve,reject)=>{const key=++id;pending.set(key,{resolve,reject});socket.send(JSON.stringify({id:key,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));setTimeout(()=>{if(pending.delete(key))reject(new Error('Workspace check timed out.'));},10000).unref();});
 let ready=false;
 for(let attempt=0;attempt<100;attempt++){
  const result=await evaluate("Boolean(document.querySelector('.workspace:not([data-loading])') && !document.documentElement.hasAttribute('data-desktop-launch'))");
  if(result.result.value){ready=true;break;}await new Promise(resolve=>setTimeout(resolve,250));
 }
 if(!ready)throw new Error('Installed workspace did not finish loading.');
 const status=await evaluate("fetch('/api/desktop/status').then(response=>response.json())");
 if(!status.result.value?.version)throw new Error('Installed app metadata was unavailable.');
 console.log(JSON.stringify({installedAppPassed:true,version:status.result.value.version,workspaceReady:true,isolatedProfile:true}));
}finally{
 socket?.close();
 if(child.exitCode===null){const exited=once(child,'exit');child.kill();await Promise.race([exited,new Promise(resolve=>setTimeout(resolve,5000))]);}
 await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:500});
}
