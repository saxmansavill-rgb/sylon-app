import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,open,rm} from 'node:fs/promises';
import {tmpdir,homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {once} from 'node:events';

const delay=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));
const tail=(value,limit=12000)=>String(value).slice(-limit);

export function devtoolsClient(socket,{timeoutMilliseconds=10000,onEvent=()=>{}}={}) {
 let id=0;
 const pending=new Map();
 const rejectPending=error=>{
  for(const task of pending.values()){clearTimeout(task.timer);task.reject(error);}
  pending.clear();
 };
 socket.addEventListener('message',event=>{
  let data;
  try{data=JSON.parse(event.data);}catch{return rejectPending(new Error('Invalid DevTools response.'));}
  if(!data.id)return onEvent(data);
  const task=pending.get(data.id);
  if(!task)return;
  pending.delete(data.id);clearTimeout(task.timer);
  data.error?task.reject(new Error(task.label+': '+data.error.message)):task.resolve(data.result);
 });
 socket.addEventListener('close',()=>rejectPending(new Error('DevTools socket closed before its command completed.')));
 socket.addEventListener('error',()=>rejectPending(new Error('DevTools socket failed.')));
 return {
  send(method,params={},label=method,timeout=timeoutMilliseconds){
   return new Promise((resolve,reject)=>{
    const key=++id;
    const timer=setTimeout(()=>{pending.delete(key);reject(new Error(`${label} timed out (${method}, ${timeout}ms).`));},timeout);
    pending.set(key,{resolve,reject,timer,label});
    try{socket.send(JSON.stringify({id:key,method,params}));}
    catch(error){pending.delete(key);clearTimeout(timer);reject(error);}
   });
  },
  close(){rejectPending(new Error('DevTools client closed.'));socket.close();}
 };
}

async function readTail(path) {
 let file;
 try{
  file=await open(path,'r');
  const {size}=await file.stat();
  const buffer=Buffer.alloc(Math.min(size,12000));
  await file.read(buffer,0,buffer.length,Math.max(0,size-buffer.length));
  return buffer.toString('utf8');
 }catch{return '';}
 finally{await file?.close();}
}

async function fetchJson(url){return(await fetch(url,{signal:AbortSignal.timeout(1500)})).json();}
const targetSummary=pages=>pages.map(({type,url})=>({type,url}));

export function selectWorkspaceTarget(pages) {
 return pages.find(page=>{
  if(page.type!=='page')return false;
  try{
   const url=new URL(page.url);
   // theme-init.js removes ?launch in the real workspace's first script.
   // Its presence means navigation/bootstrap has not reached that signal yet.
   return url.protocol==='sylon:'&&url.host==='workspace'&&url.pathname==='/'&&url.search===''&&!url.username&&!url.password;
  }catch{return false;}
 });
}

// arch 'x86_64' runs the Intel half of a universal Mac app under Rosetta.
export async function smoke(executable,{arch}={}) {
 if(!executable)throw new Error('Pass the installed executable path.');
 const profile=await mkdtemp(join(tmpdir(),'sylon-installed-smoke-'));
 await mkdir(join(profile,'workspace'));
 await writeFile(join(profile,'workspace','workspace.json'),JSON.stringify({listings:[],conversations:[],whatsappThreads:[]}));
 // A saved connection and workspace mean the first-launch choice screen never blocks the check.
 await writeFile(join(profile,'connection.json'),JSON.stringify({mode:'local'}));
 const logFile=join(profile,'electron.log');
 const redact=value=>String(value).split(profile).join('<fixture-profile>').split(executable).join('<fixture-executable>').split(homedir()).join('<home>');
 const launch=['--user-data-dir='+profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',
  '--enable-logging=file','--log-file='+logFile];
 // arch(1) replaces itself with the app, so the child is still the app process.
 const child=spawn(arch?'/usr/bin/arch':executable,arch?['-'+arch,executable,...launch]:launch,{stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='',launchError,endpoint,socket,client,pageState,targets=[];
 let stage='launch';
 const events=[];
 const stages=[];
 const started=Date.now();
 const mark=value=>{stage=value;stages.push({stage,elapsedMilliseconds:Date.now()-started});console.log(JSON.stringify({packagedSmokeStage:stage,isolatedProfile:true}));};
 child.stdout.on('data',chunk=>{stdout=tail(stdout+chunk);});
 child.stderr.on('data',chunk=>{stderr=tail(stderr+chunk);});
 child.on('error',error=>{launchError=error;});
 const checkChild=()=>{
  if(launchError)throw launchError;
  if(child.exitCode!==null||child.signalCode!==null)throw new Error('Installed app exited before the smoke check completed: '+(child.signalCode??child.exitCode));
 };
 const evaluate=async(expression,label,timeout)=>{
  const result=await client.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},label,timeout);
  if(result.exceptionDetails)throw new Error(label+': '+(result.exceptionDetails.exception?.description||result.exceptionDetails.text));
  return result.result?.value;
 };
 try{
  mark('debugger discovery');
  let target;
  // Rosetta translates the whole app on its first Intel launch, which takes much longer.
  const patience=arch?180000:25000;
  const requestPatience=arch?60000:5000;
  const discoveryDeadline=Date.now()+patience;
  while(Date.now()<discoveryDeadline){
   checkChild();
   try{
    // Chromium writes this file inside our new fixture profile; never attach to another app's fixed port.
    const [port]=String(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/);
    if(!/^\d+$/.test(port)||Number(port)<1||Number(port)>65535)throw new Error('Invalid fixture debugger port.');
    endpoint='http://127.0.0.1:'+port;
    const pages=await fetchJson(endpoint+'/json/list');
    targets=targetSummary(pages);
    target=selectWorkspaceTarget(pages);
    if(target)break;
   }catch{}
   await delay(250);
  }
  if(!target)throw new Error('Installed workspace bootstrap did not finish before debugger attachment.');
  mark('debugger connection');
  socket=new WebSocket(target.webSocketDebuggerUrl);
  await once(socket,'open',{signal:AbortSignal.timeout(5000)});
  client=devtoolsClient(socket,{onEvent:event=>{
   let detail;
   if(event.method==='Runtime.exceptionThrown')detail=event.params.exceptionDetails.exception?.description||event.params.exceptionDetails.text;
   if(event.method==='Runtime.consoleAPICalled'&&['error','warning'].includes(event.params.type))detail=event.params.args.map(arg=>arg.value??arg.description??arg.type).join(' ');
   if(event.method==='Inspector.targetCrashed'||event.method==='Inspector.detached')detail=JSON.stringify(event.params);
   if(event.method==='Network.loadingFailed')detail=JSON.stringify({errorText:event.params.errorText,type:event.params.type,canceled:event.params.canceled});
   if(detail){events.push({method:event.method,detail:tail(detail,1000)});if(events.length>20)events.shift();}
  }});
  mark('renderer diagnostics');
  await client.send('Runtime.enable',{},'enable renderer diagnostics');
  await client.send('Network.enable',{},'enable request diagnostics');
  mark('workspace readiness');
  const readinessDeadline=Date.now()+patience;
  while(Date.now()<readinessDeadline){
   checkChild();
   pageState=await evaluate(`({readyState:document.readyState,
    workspacePresent:Boolean(document.querySelector('.workspace')),
    workspaceLoading:Boolean(document.querySelector('.workspace[data-loading]')),
    desktopLaunch:document.documentElement.hasAttribute('data-desktop-launch'),
    loadError:document.getElementById('load-error')?.hidden===false?document.getElementById('load-error').textContent:null})`,'workspace readiness');
   if(pageState.loadError)throw new Error('Installed workspace load failed: '+pageState.loadError);
   if(pageState.workspacePresent&&!pageState.workspaceLoading&&!pageState.desktopLaunch)break;
   await delay(250);
  }
  if(!pageState?.workspacePresent||pageState.workspaceLoading||pageState.desktopLaunch)throw new Error('Installed workspace did not finish loading.');
  mark('installed metadata');
  const status=await evaluate(`fetch('/api/desktop/status',{signal:AbortSignal.timeout(${requestPatience})}).then(response=>{
   if(!response.ok)throw new Error('Desktop status HTTP '+response.status);return response.json();})`,'installed metadata request',requestPatience+5000);
  if(!status?.version)throw new Error('Installed app metadata was unavailable.');
  console.log(JSON.stringify({installedAppPassed:true,version:status.version,workspaceReady:true,isolatedProfile:true,...(arch?{arch}:{})}));
 }catch(error){
  if(endpoint)try{targets=targetSummary(await fetchJson(endpoint+'/json/list'));}catch{}
  console.error(JSON.stringify({installedAppPassed:false,stage,stages,isolatedProfile:true,
   process:{exitCode:child.exitCode,signalCode:child.signalCode,launchError:launchError?.message},targets,pageState,events,
   stdout,stderr,electronLog:await readTail(logFile)},(_key,value)=>typeof value==='string'?redact(value):value));
  throw error;
 }finally{
  if(child.exitCode===null&&child.signalCode===null&&client)await client.send('Browser.close',{},'fixture shutdown',1000).catch(()=>{});
  client?.close();
  if(!client)socket?.close();
  if(child.exitCode===null&&child.signalCode===null){
   const exited=once(child,'exit');child.kill();
   await Promise.race([exited,delay(5000)]);
  }
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:500});
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await smoke(process.argv[2]);
