import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openDeviceAI,validAIFrame,readDeviceResponse} from '../desktop/device-ai.mjs';
import {openAssistantTickets} from '../src/assistant-context.mjs';
import {readStored} from './stored-state.mjs';

const model='existing-local-model';
const reply=(answer,sources)=>Response.json({choices:[{message:{content:JSON.stringify({answer,sources})},finish_reason:'stop'}],usage:{prompt_tokens:30,completion_tokens:15}});
async function fixture(run,{duringInference,pollMilliseconds=50}={}){
 const directory=await mkdtemp(join(tmpdir(),'sylon-device-test-'));await mkdir(join(directory,'workspace'));
 const saved={enabled:true,baseUrl:'http://127.0.0.1:1234',model,testedAt:'2026-12-01'};
 await writeFile(join(directory,'workspace/local-ai.json'),JSON.stringify(saved));
 const localData='{"localPrivateRecord":"Must never enter shared inference"}';await writeFile(join(directory,'workspace/workspace.json'),localData);
 const before=await readFile(join(directory,'workspace/local-ai.json'),'utf8');
 const state={listings:[{id:'oak',title:'Fictional Oak',area:'Cape Town',price:1200000,status:'Active'}],contacts:[],conversations:[],calendar:[],deals:[],tasks:[],leads:[],whatsappThreads:[]};
 let scope='initial-scope',frame=1,loggedIn=true,team='team-a';const bodies=[],prompts=[];const tickets=openAssistantTickets();
 const access={binding:()=>scope,snapshot:()=>structuredClone(state)};
 const session=()=>({mode:'pilot',account:{id:'agent-a'},workspace:{id:team,role:'agent'},aiScope:scope});
 const context={capture:()=>({origin:'https://sylon.example.test',frame}),async request(path,{body,workspaceId}={}){
  bodies.push({path,body});if(!loggedIn||workspaceId&&workspaceId!==team)return Response.json({error:'Sign in again.'},{status:401});
  try{if(path==='/api/session')return Response.json(session());if(path==='/api/assistant/local-context')return Response.json(tickets.issue(body,access));if(path==='/api/assistant/local-context/validate')return Response.json(tickets.validate(body,access));assert.fail('Unexpected request path');}
  catch(error){return Response.json({error:error.message},{status:error.status??500});}
 }};
 const f={directory,state,bodies,prompts,context,saved,scope:value=>{scope=value;},frame:()=>{frame++;},logout:()=>{loggedIn=false;},team:()=>{team='team-b';},before};
 const ai=await openDeviceAI({directory,pollMilliseconds,fetchResponse:async(url,options)=>{
  assert.match(url,/^http:\/\/127\.0\.0\.1:1234\//);assert.equal(options.redirect,'error');
  if(url.endsWith('/api/v1/models'))return Response.json({models:[{type:'llm',key:model,display_name:'Existing local model',loaded_instances:[{id:model}]}]});
  assert(url.endsWith('/v1/chat/completions'));const payload=JSON.parse(options.body);assert.equal(payload.model,model);
  const sources=JSON.parse(payload.messages[1].content.split('\n\n').at(-1)).evidence;prompts.push(payload);
  assert(!JSON.stringify(payload).includes('localPrivateRecord'));
  if(sources.length&&duringInference)return duringInference(f,options,sources);
  return sources.length?reply('Fictional Oak is listed at R1,200,000.',[sources.find(source=>source.title==='Fictional Oak').ref]):reply('Ready.',[]);
 }});f.ai=ai;
 try{await run(f);}finally{await ai.close();await rm(directory,{recursive:true,force:true});}
}
test('device inference uses server-authorized shared facts and leaves local records/model settings untouched',()=>fixture(async f=>{
 const status=await f.ai.invoke('inspect',undefined,f.context);assert.equal(status.model,model);assert.equal(status.connected,true);
 const result=await f.ai.invoke('answer',{question:'Price for Fictional Oak'},f.context);
 assert.match(result.answer,/1,200,000/);assert.deepEqual(result.sources,[{key:'listing/oak',contact:'Fictional Oak',page:'listings',recordId:'oak'}]);
 assert.deepEqual(await readStored(join(f.directory,'workspace'),'local-ai'),JSON.parse(f.before));
 assert.match(await readFile(join(f.directory,'workspace/workspace.json'),'utf8'),/Must never enter shared inference/);
 assert(!JSON.stringify(f.bodies).includes(result.answer));
 assert(f.bodies.some(row=>row.body?.stage==='before'));assert(f.bodies.some(row=>row.body?.stage==='complete'));
 const usage=await readStored(f.directory,'device-ai-usage');assert.equal(usage.localBrainUsage[0].requests,1);assert(!JSON.stringify(usage).includes('Fictional Oak'));
}));
for(const [name,change] of [['fact change',f=>{f.state.listings[0].price++;}],['permission change',f=>f.scope('changed-role')],['logout',f=>f.logout()],['team switch',f=>f.team()],['frame or origin change',f=>f.frame()]]){
 test('device discards an answer after '+name,()=>fixture(async f=>{
  await assert.rejects(f.ai.invoke('answer',{question:'Price for Fictional Oak'},f.context));
 },{duringInference:async f=>{change(f);return reply('Must not be displayed.',[1]);}}));
}
test('revocation aborts a running local request rather than waiting to display its answer',()=>fixture(async f=>{
 await assert.rejects(f.ai.invoke('answer',{question:'Price for Fictional Oak'},f.context));
},{pollMilliseconds:10,duringInference:(f,options)=>new Promise((_resolve,reject)=>{setTimeout(()=>f.scope('revoked'),15);options.signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});})}));
test('disconnect cancels active inference and close settles settings ownership before reopening',()=>fixture(async f=>{
 let started;const entered=new Promise(resolve=>{started=resolve;});f.enter=started;
 const pending=f.ai.invoke('answer',{question:'Price for Fictional Oak'},f.context);pending.catch(()=>{});
 await entered;await f.ai.invoke('configure',{action:'disconnect'},f.context);await assert.rejects(pending);
 await f.ai.close();const settings=await readStored(join(f.directory,'workspace'),'local-ai');assert.equal(settings.enabled,false);assert.equal(settings.model,model);
},{duringInference:(f,options)=>new Promise((_resolve,reject)=>{f.enter();options.signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});})}));
test('native input rejects arbitrary endpoints and oversized data without model requests',()=>fixture(async f=>{
 for(const data of [{question:'x'.repeat(501)},{question:'Price',url:'https://example.test'}, {question:'Price',previousSources:Array(11).fill('a')}])await assert.rejects(f.ai.invoke('answer',data,f.context),error=>error.status===400);
 for(const address of ['https://example.test','http://192.168.1.1:1234','http://127.0.0.1:1234/redirect'])await assert.rejects(f.ai.invoke('inspect',{address},f.context),error=>error.status===400);
 assert.equal(f.prompts.length,0);
}));
test('native bridge accepts only the exact current main frame/window/origin',()=>{
 const mainFrame={url:'https://sylon.example.test/'},contents={mainFrame};const event={sender:contents,senderFrame:mainFrame};assert(validAIFrame(event,contents,'https://sylon.example.test'));
 assert(!validAIFrame({...event,sender:{}},contents,'https://sylon.example.test'));
 assert(!validAIFrame({...event,senderFrame:{url:mainFrame.url}},contents,'https://sylon.example.test'));
 assert(!validAIFrame(event,contents,'https://another.example.test'));
 mainFrame.url='https://user:secret@sylon.example.test/';assert(!validAIFrame(event,contents,'https://sylon.example.test'));
});
test('workspace responses are bounded and error details never become a transport endpoint',async()=>{
 await assert.rejects(readDeviceResponse(Response.json({data:'x'.repeat(66000)})),error=>error.status===503);
 await assert.rejects(readDeviceResponse(Response.json({error:'Sign in again.'},{status:401})),error=>error.status===401);
});
