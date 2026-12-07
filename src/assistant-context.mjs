import {createHash,randomBytes} from 'node:crypto';
import {HttpError} from './listing-details.mjs';
import {selectLocalSources} from './local-ai.mjs';
import {scopedMessages} from './inbox.mjs';
import {canSeeLead} from './lead-routing.mjs';
import {calendarVisible,canReadWork} from './work.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function assistantQuestion(data){
 if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(key=>!['question','previousSources'].includes(key))||
  typeof data.question!=='string'||!data.question.trim()||data.question.length>500||
  (data.previousSources!==undefined&&(!Array.isArray(data.previousSources)||data.previousSources.length>10||data.previousSources.some(key=>typeof key!=='string'||key.length>180))))throw new HttpError(400,'Enter a question of at most 500 characters and up to 10 source references.');
 return {question:data.question.trim(),previousSources:data.previousSources??[]};
}
export function authorizedAssistantSnapshot(state,actor){
 const scoped=scopedMessages(state,actor);
 scoped.leads=scoped.leads.filter(row=>canSeeLead(row,actor));
 scoped.tasks=scoped.tasks.filter(row=>canReadWork(row,actor));
 scoped.deals=scoped.deals.filter(row=>canReadWork(row,actor));
 scoped.calendar=scoped.calendar.filter(row=>calendarVisible(scoped,row,actor));
 return scoped;
}
export function openAssistantTickets({now=()=>Date.now(),lifetime=180000,maxTickets=500}={}){
 const tickets=new Map();
 const clean=()=>{for(const [id,ticket] of tickets)if(ticket.expiresAt<=now())tickets.delete(id);};
 return {
  issue(data,{binding,snapshot}){
   clean();const question=assistantQuestion(data);
   if(tickets.size>=maxTickets)throw new HttpError(429,'Sylon is checking other requests. Try again shortly.');
   const sources=selectLocalSources(snapshot(),question.question,question.previousSources).map(({key,label,page,recordId,facts})=>({key,label,page,recordId,facts}));
   if(Buffer.byteLength(JSON.stringify(sources))>24000)throw new HttpError(400,'Ask about fewer records for this local model.');
   const id=randomBytes(32).toString('base64url'),expiresAt=now()+lifetime;
   const scope=binding();
   tickets.set(id,{...question,binding:digest(scope),facts:digest(sources),expiresAt});
   return {ticket:id,scope,expiresAt:new Date(expiresAt).toISOString(),sources};
  },
  validate(data,{binding,snapshot}){
   clean();
   if(!data||Object.keys(data).some(key=>!['ticket','stage'].includes(key))||!/^[A-Za-z0-9_-]{43}$/.test(data.ticket??'')||!['before','during','complete'].includes(data.stage))throw new HttpError(400,'Invalid local AI context check.');
   const ticket=tickets.get(data.ticket);
   if(!ticket)throw new HttpError(409,'This local AI context expired. Ask again.');
   const sources=selectLocalSources(snapshot(),ticket.question,ticket.previousSources).map(({key,label,page,recordId,facts})=>({key,label,page,recordId,facts}));
   if(ticket.binding!==digest(binding())||ticket.facts!==digest(sources)){tickets.delete(data.ticket);throw new HttpError(409,'Your access or the source records changed. Ask again for the latest details.');}
   if(data.stage==='complete')tickets.delete(data.ticket);
   return {valid:true};
  }
 };
}
