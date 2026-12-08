import {join} from 'node:path';
import {openLocalAI,localModelAddress} from '../src/local-ai.mjs';
import {openJsonStore} from '../src/store.mjs';
import {registerSqlite,sqliteStorage} from '../src/sqlite-storage.mjs';
import {assistantQuestion} from '../src/assistant-context.mjs';
import {HttpError} from '../src/listing-details.mjs';

const scopeKey=value=>JSON.stringify(value);
export function validAIFrame(event,contents,origin){
 try{return event.sender===contents&&event.senderFrame===contents.mainFrame&&new URL(event.senderFrame.url).origin===origin&&!new URL(event.senderFrame.url).username&&!new URL(event.senderFrame.url).password;}catch{return false;}
}
export async function readDeviceResponse(response){
 const reader=response.body?.getReader();if(!reader)throw new HttpError(503,'The workspace returned an unreadable response.');let length=0;const chunks=[];
 try{while(true){const {value,done}=await reader.read();if(done)break;length+=value.byteLength;if(length>65536){await reader.cancel();throw new Error();}chunks.push(Buffer.from(value));}const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!response.ok)throw new HttpError(response.status,typeof data.error==='string'?data.error:'Your workspace access changed. Sign in again.');return data;}
 catch(error){if(error instanceof HttpError)throw error;throw new HttpError(503,'The workspace returned an unreadable response.');}finally{reader.releaseLock();}
}
export async function openDeviceAI({directory,fetchResponse=fetch,pollMilliseconds=1500}={}){
 const usage=await openJsonStore(directory,'device-ai-usage',()=>({localBrainUsage:[]}));
 // Share the local workspace server's copy of the model settings, kept in the workspace folder's SQLite file.
 const workspace=join(directory,'workspace');const sqlite=sqliteStorage(workspace)?null:await registerSqlite(workspace);
 const ai=await openLocalAI({directory:workspace,store:usage,fetchResponse});
 const pending=new Set();let closed=false,generation=0,active;
 const cancel=()=>{generation++;active?.abort();ai.cancel();};
 async function run(action,data,context){
  if(closed)throw new HttpError(409,'This device connection changed. Try again.');
  if(!['inspect','configure','answer','usage'].includes(action))throw new HttpError(400,'Unknown local AI action.');
  const original=scopeKey(context.capture()),epoch=generation;
  const assertCurrent=()=>{if(closed||epoch!==generation||scopeKey(context.capture())!==original)throw new HttpError(409,'Your workspace or device connection changed. Ask again.');};
  const request=async(path,body,workspaceId,signal)=>{assertCurrent();const result=await readDeviceResponse(await context.request(path,{body,workspaceId,signal}));assertCurrent();return result;};
  const session=await request('/api/session');if(!session.account||session.mode!=='pilot')throw new HttpError(401,'Sign in to your shared workspace first.');
  const workspaceId=session.workspace.id;
  const identity=async()=>{const current=await request('/api/session',undefined,workspaceId);if(!session.aiScope||current.aiScope!==session.aiScope)throw new HttpError(409,'Your account or team permissions changed. Try again.');};
  if(action==='inspect'){
   if(data!==undefined&&(!data||Object.keys(data).some(key=>key!=='address')||typeof data.address!=='string'||data.address.length>200))throw new HttpError(400,'Choose a local LM Studio address.');
   if(data?.address)localModelAddress(data.address);
   const result=await ai.inspect(data?.address);await identity();assertCurrent();return {...result,device:true};
  }
  if(action==='usage'){if(data!==undefined)throw new HttpError(400,'Invalid local usage request.');return ai.usage();}
  if(action==='configure'){
   if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(key=>!['action','model','baseUrl'].includes(key))||!['connect','disconnect'].includes(data.action)||typeof(data.model??'')!=='string'||(data.model??'').length>200||typeof(data.baseUrl??'')!=='string'||(data.baseUrl??'').length>200)throw new HttpError(400,'Choose a downloaded model and local address.');
   const result=await ai.configure(data,{verifyScope:identity});assertCurrent();await identity();return {...result,device:true};
  }
  const question=assistantQuestion(data);if(active)throw new HttpError(409,'Sylon is already answering. Wait for it to finish.');
  const controller=new AbortController();active=controller;let timer,checking=false,invalid;
  try{
   const issued=await request('/api/assistant/local-context',question,workspaceId,controller.signal);
   if(issued?.scope!==session.aiScope)throw new HttpError(409,'Your account or workspace changed. Ask again.');
   if(!issued||!/^[A-Za-z0-9_-]{43}$/.test(issued.ticket??'')||!Array.isArray(issued.sources)||!Number.isFinite(Date.parse(issued.expiresAt))||Date.parse(issued.expiresAt)<=Date.now())throw new HttpError(503,'The authorised workspace context could not be checked.');
   const verify=async(stage='before')=>{if(invalid)throw invalid;assertCurrent();const checked=await request('/api/assistant/local-context/validate',{ticket:issued.ticket,stage},workspaceId,controller.signal);if(checked.valid!==true)throw new HttpError(409,'Your source records changed. Ask again.');};
   timer=setInterval(()=>{if(checking)return;checking=true;void verify('during').catch(error=>{invalid=error;controller.abort();ai.cancel();}).finally(()=>{checking=false;});},pollMilliseconds);
   const result=await ai.answerAuthorized(question.question,issued.sources,{verify,signal:controller.signal});
   clearInterval(timer);while(checking)await new Promise(resolve=>setTimeout(resolve,5));
   await verify('complete');assertCurrent();if(invalid)throw invalid;return result;
  }catch(error){if(invalid)throw invalid;throw error;}
  finally{clearInterval(timer);if(active===controller)active=undefined;}
 }
 return {cancel,invoke(action,data,context){const operation=run(action,data,context);pending.add(operation);operation.then(()=>pending.delete(operation),()=>pending.delete(operation));return operation;},async close(){closed=true;cancel();await Promise.allSettled([...pending]);sqlite?.close();}};
}

// Keep one owner of local-ai.json until every cancelled operation has settled.
export function deviceAIOwner(open) {
 let current, opening, closing;
 return {
  get() {
   if (closing) throw new HttpError(409, 'The device connection is changing. Try again shortly.');
   if (current) return Promise.resolve(current);
   return opening ??= Promise.resolve().then(open).then(ai => {
    current = ai; opening = undefined; return ai;
   }, error => { opening = undefined; throw error; });
  },
  cancel() { current?.cancel(); },
  close() {
   if (closing) return closing;
   closing = (async () => {
    const ai = current ?? await opening;
    await ai?.close();
    current = undefined; opening = undefined;
   })().finally(() => { closing = undefined; });
   return closing;
  }
 };
}
