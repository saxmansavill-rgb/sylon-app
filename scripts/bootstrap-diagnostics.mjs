import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,open,rm} from 'node:fs/promises';
import {tmpdir,homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {once} from 'node:events';
import {devtoolsClient} from './packaged-smoke.mjs';

const delay=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));
const limit=value=>String(value).slice(-8000);

export function diagnosticLocation(value) {
 try {
  const url=new URL(value);
  if(url.protocol==='sylon:')return {kind:'local-workspace',path:url.pathname,launch:url.search==='?launch'};
  if(url.protocol==='https:')return {kind:'connected-https',root:url.pathname==='/'};
  if(url.protocol==='file:')return {kind:'bundled-file',name:url.pathname.split('/').at(-1)};
  return {kind:url.protocol};
 }catch{return {kind:'invalid'};}
}

// This function runs only through the inspector of a disposable diagnostic app.
// It observes the installed payload; it is never packaged with the product.
function installMainProbe({journal,profile},location) {
 const require=process.getBuiltinModule('module').createRequire(process.execPath);
 const {app,webContents,utilityProcess,dialog}=require('electron');
 const fs=process.getBuiltinModule('fs');
 const path=process.getBuiltinModule('path');
 const {pathToFileURL}=process.getBuiltinModule('url');
 const home=process.getBuiltinModule('os').homedir();
 const appPath=app.getAppPath();
 let count=0;
 const started=Date.now();
 const redact=value=>String(value).split(profile).join('<fixture-profile>').split(appPath).join('<installed-app>').split(home).join('<home>').replace(/\b[a-f0-9]{64}\b/gi,'<redacted-token>').slice(-1500);
 const record=(event,details={})=>{
  if(count++>=100)return;
  fs.appendFileSync(journal,JSON.stringify({elapsedMilliseconds:Date.now()-started,event,...details},(_key,value)=>typeof value==='string'?redact(value):value)+'\n');
 };
 const systemRootPresent=env=>Object.keys(env).some(key=>key.toLowerCase()==='systemroot');
 record('probe-installed',{platform:process.platform,electron:process.versions.electron,node:process.versions.node,packaged:app.isPackaged,mainSystemRootPresent:systemRootPresent(process.env)});
 const originalFork=utilityProcess.fork;
 utilityProcess.fork=function(modulePath,args=[],options={}) {
  record('backend-fork',{serverEntrypoint:path.basename(modulePath)==='server.mjs',systemRootPresent:systemRootPresent(options.env||process.env),stdioObservedWithPipes:true});
  const child=originalFork.call(this,modulePath,args,{...options,stdio:'pipe'});
  child.once('spawn',()=>record('backend-spawn'));
  child.once('exit',code=>record('backend-exit',{code}));
  child.on('message',message=>record('backend-message',{portReady:Number.isInteger(message?.port)}));
  child.stdout?.on('data',chunk=>record('backend-stdout',{text:String(chunk)}));
  child.stderr?.on('data',chunk=>record('backend-stderr',{text:String(chunk)}));
  return child;
 };
 const showErrorBox=dialog.showErrorBox;
 dialog.showErrorBox=function(...args){record('modal-error-box');return showErrorBox.apply(this,args);};
 app.on('session-created',session=>{
  const handle=session.protocol.handle.bind(session.protocol);
  session.protocol.handle=(scheme,handler)=>handle(scheme,async request=>{
   const at=location(request.url);
   const watched=['/','/theme-init.js','/design/tokens.css','/design/sylon.css','/api/session','/api/workspace','/api/desktop/status'].includes(at.path);
   if(watched)record('protocol-request',{method:request.method,location:at});
   try{
    const response=await handler(request);
    if(watched||response.status>=400)record('protocol-response',{location:at,status:response.status});
    return response;
   }catch(error){record('protocol-error',{location:at,error:error.stack||error.message});throw error;}
  });
 });
 app.on('web-contents-created',(_event,contents)=>{
  record('web-contents-created',{id:contents.id});
  contents.on('did-start-navigation',(_event,url,_inPlace,mainFrame)=>record('navigation-start',{id:contents.id,mainFrame,location:location(url)}));
  contents.on('did-navigate',(_event,url)=>record('navigation-committed',{id:contents.id,location:location(url)}));
  contents.on('dom-ready',()=>record('dom-ready',{id:contents.id,location:location(contents.getURL())}));
  contents.on('did-finish-load',()=>record('load-finished',{id:contents.id,location:location(contents.getURL())}));
  contents.on('did-fail-load',(_event,code,description,url,mainFrame)=>record('load-failed',{id:contents.id,code,description,mainFrame,location:location(url)}));
  contents.on('preload-error',(_event,_preload,error)=>record('preload-error',{error:error.stack||error.message}));
  contents.on('render-process-gone',(_event,{reason,exitCode})=>record('renderer-gone',{id:contents.id,reason,exitCode}));
  contents.on('unresponsive',()=>record('renderer-unresponsive',{id:contents.id}));
 });
 app.on('browser-window-created',(_event,window)=>window.once('ready-to-show',()=>record('window-ready-to-show')));
 app.on('child-process-gone',(_event,{type,reason,exitCode})=>record('child-process-gone',{type,reason,exitCode}));
 app.on('certificate-error',()=>record('certificate-error'));
 process.on('uncaughtExceptionMonitor',error=>record('uncaught-exception',{error:error.stack||error.message}));
 app.whenReady().then(async()=>{
  record('app-ready');
  try{
   const moduleURL=pathToFileURL(path.join(appPath,'src','workspace-assets.mjs'));
   for(const asset of ['index.html','theme-init.js']){
    // Match the production module's URL-based asset lookup, without inspector dynamic import.
    const bytes=await fs.promises.readFile(new URL('../public/'+asset,moduleURL));
    record('asset-read-probe',{asset,readable:true,bytes:bytes.length});
   }
  }catch(error){record('asset-read-error',{error:error.stack||error.message});}
  for(const milliseconds of [5000,15000,25000])setTimeout(()=>{
   record('main-snapshot',{contents:webContents.getAllWebContents().map(contents=>({id:contents.id,loading:contents.isLoading(),crashed:contents.isCrashed(),location:location(contents.getURL())})),
    processes:app.getAppMetrics().map(({type,cpu})=>({type,cpuPercent:Math.round(cpu.percentCPUUsage*100)/100}))});
  },milliseconds);
 });
 return {installed:true};
}

async function readTail(path) {
 let file;
 try{
  file=await open(path,'r');const {size}=await file.stat();const buffer=Buffer.alloc(Math.min(size,8000));
  await file.read(buffer,0,buffer.length,Math.max(0,size-buffer.length));return buffer.toString();
 }catch{return '';}
 finally{await file?.close();}
}

export async function diagnoseBootstrap(executable,mode) {
 if(!executable)throw new Error('Pass the installed executable path.');
 if(!['local','fresh-connected'].includes(mode))throw new Error('Unknown bootstrap diagnostic mode.');
 const profile=await mkdtemp(join(tmpdir(),'sylon-bootstrap-diagnostic-'));
 if(mode==='local'){
  await mkdir(join(profile,'workspace'));
  await writeFile(join(profile,'workspace','workspace.json'),JSON.stringify({listings:[],conversations:[],whatsappThreads:[]}));
  await writeFile(join(profile,'connection.json'),JSON.stringify({mode:'local'}));
 }
 const journal=join(profile,'main-events.jsonl');const electronLog=join(profile,'electron.log');
 const child=spawn(executable,['--user-data-dir='+profile,'--inspect-brk=127.0.0.1:0','--enable-logging=file','--log-file='+electronLog],{stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='',launchError,client,socket;
 const events=[];
 const redact=value=>String(value).split(profile).join('<fixture-profile>').split(executable).join('<fixture-executable>').split(homedir()).join('<home>').replace(/\b[a-f0-9]{64}\b/gi,'<redacted-token>');
 child.stdout.on('data',chunk=>{stdout=limit(stdout+chunk);});
 child.stderr.on('data',chunk=>{stderr=limit(stderr+chunk);});
 child.on('error',error=>{launchError=error;});
 let stage='main inspector discovery',errorMessage;
 try{
  console.log(JSON.stringify({diagnosticOnly:true,mode,stage,isolatedProfile:true,defaultValidationUnchanged:true}));
  const deadline=Date.now()+10000;let inspector;
  while(Date.now()<deadline){
   if(launchError)throw launchError;
   if(child.exitCode!==null||child.signalCode!==null)throw new Error('Diagnostic app exited before inspector discovery.');
   inspector=stderr.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[a-z0-9-]+)/i)?.[1];
   if(inspector)break;await delay(100);
  }
  if(!inspector)throw new Error('Main inspector endpoint was not published.');
  socket=new WebSocket(inspector);await once(socket,'open',{signal:AbortSignal.timeout(5000)});
  let paused=false;
  client=devtoolsClient(socket,{timeoutMilliseconds:5000,onEvent:event=>{if(event.method==='Debugger.paused')paused=true;}});
  await client.send('Runtime.enable');await client.send('Debugger.enable');
  await client.send('Runtime.runIfWaitingForDebugger');
  stage='main instrumentation';const pauseDeadline=Date.now()+5000;
  while(!paused&&Date.now()<pauseDeadline)await delay(50);
  if(!paused)throw new Error('Main process did not pause before app startup.');
  const expression=`(${installMainProbe.toString()})(${JSON.stringify({journal,profile})},${diagnosticLocation.toString()})`;
  const result=await client.send('Runtime.evaluate',{expression,returnByValue:true},'install fixture diagnostics');
  if(result.exceptionDetails||!result.result?.value?.installed)throw new Error('Could not install main diagnostics: '+(result.exceptionDetails?.exception?.description||result.exceptionDetails?.text||'no acknowledgement'));
  await client.send('Debugger.resume');
  stage='observing bootstrap';const observeDeadline=Date.now()+30000;
  while(Date.now()<observeDeadline){
   try{events.splice(0,events.length,...String(await readFile(journal,'utf8')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)));}catch{}
   if(events.some(event=>event.event==='modal-error-box'||event.event==='backend-exit'))break;
   if(events.some(event=>event.event==='main-snapshot'&&event.contents.some(contents=>!contents.loading&&!contents.crashed&&
    (mode==='local'?contents.location.kind==='local-workspace'&&!contents.location.launch:contents.location.kind==='connected-https'))))break;
   if(child.exitCode!==null||child.signalCode!==null)break;
   await delay(1000);
  }
 }catch(error){errorMessage=error.message;}
 finally{
  try{events.splice(0,events.length,...String(await readFile(journal,'utf8')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)));}catch{}
  console.log(JSON.stringify({diagnosticOnly:true,mode,stage,isolatedProfile:true,defaultValidationUnchanged:true,error:errorMessage,
   process:{exitCode:child.exitCode,signalCode:child.signalCode},events,stdout,stderr,electronLog:await readTail(electronLog)},(_key,value)=>typeof value==='string'?redact(value):value));
  if(client&&child.exitCode===null&&child.signalCode===null)await client.send('Runtime.evaluate',{expression:"process.getBuiltinModule('module').createRequire(process.execPath)('electron').app.quit()"},'diagnostic app shutdown',1000).catch(()=>{});
  client?.close();if(!client)socket?.close();
  if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill();await Promise.race([exited,delay(5000)]);}
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:500});
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 for(const mode of ['local','fresh-connected'])await diagnoseBootstrap(process.argv[2],mode);
}
