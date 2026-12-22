import test from 'node:test';
import assert from 'node:assert/strict';
import {assistantQuestion,authorizedAssistantSnapshot,openAssistantTickets} from '../src/assistant-context.mjs';
import {actorFor} from '../src/permissions.mjs';

function fixture(){
 const state={listings:[{id:'oak',title:'Fictional Oak',area:'Cape Town',price:1200000,status:'Active'}],contacts:[],conversations:[],calendar:[],deals:[],tasks:[],leads:[],whatsappThreads:[]};
 const actor=actorFor({id:'agent-a',role:'agent',agency:true,members:[{id:'agent-a',role:'agent'},{id:'agent-b',role:'agent'}]});
 let scope='account-a/session-a/team-a/role-agent',time=Date.now();
 const tickets=openAssistantTickets({now:()=>time});
 const access={binding:()=>scope,snapshot:()=>authorizedAssistantSnapshot(structuredClone(state),actor)};
 return {state,actor,tickets,access,scope:value=>{scope=value;},advance:()=>{time+=180001;}};
}
test('local context includes permitted shared evidence and omits protected and unapproved chat-derived facts',()=>{
 const f=fixture();
 f.state.leads.push({id:'private-lead',kind:'enquiry',name:'Protected lead',ownerId:'agent-b',pool:false,status:'open'});
 f.state.tasks.push({id:'private-task',title:'Protected task',ownerId:'agent-b'});
 f.state.deals.push({id:'private-deal',title:'Protected deal',ownerId:'agent-b',outcome:'Open',value:0,commission:0});
 for(const [id,brainAccess,ownerId] of [['approved','approved','agent-a'],['unapproved',undefined,'agent-a'],['protected','approved','agent-b']]){
  f.state.whatsappThreads.push({id,contact:id+' chat secret',brainAccess,inbox:{ownerId},messages:[{direction:'incoming',type:'text',text:id+' facts',at:'2026-12-01'}]});
  f.state.contacts.push({id:id+'-contact',name:id+' contact secret',whatsappThreadId:id});
  f.state.conversations.push({id:id+'-conversation',contact:id+' derived secret',notes:'Sensitive derived notes',whatsappThreadId:id});
 }
 const issued=f.tickets.issue({question:'Summarize all contacts, tasks, deals, leads and conversations'},f.access);
 const data=JSON.stringify(issued.sources);
 assert.match(data,/approved facts|approved contact/);
 assert.doesNotMatch(data,/Protected|protected chat|unapproved|protected contact|protected derived/);
 assert.equal(issued.scope,'account-a/session-a/team-a/role-agent');
});
test('context is short-lived, bound to selected fact digests and current identity, and consumed once',()=>{
 for(const change of [f=>f.scope('different-session'),f=>f.scope('different-team'),f=>f.scope('different-role'),f=>{f.state.listings[0].price++;},f=>f.advance()]){
  const f=fixture(),issued=f.tickets.issue({question:'Price for Fictional Oak'},f.access);change(f);
  assert.throws(()=>f.tickets.validate({ticket:issued.ticket,stage:'before'},f.access),error=>error.status===409);
 }
 const f=fixture(),issued=f.tickets.issue({question:'Price for Fictional Oak'},f.access);
 assert.deepEqual(f.tickets.validate({ticket:issued.ticket,stage:'before'},f.access),{valid:true});
 assert.deepEqual(f.tickets.validate({ticket:issued.ticket,stage:'complete'},f.access),{valid:true});
 assert.throws(()=>f.tickets.validate({ticket:issued.ticket,stage:'complete'},f.access),error=>error.status===409);
});
test('context requests reject oversized inputs, unknown fields and arbitrary transport parameters',()=>{
 for(const data of [{question:'x'.repeat(501)},{question:'ok',url:'https://example.test'},{question:'ok',previousSources:Array(11).fill('listing/a')},{question:'ok',previousSources:['x'.repeat(181)]},null,[]])assert.throws(()=>assistantQuestion(data),error=>error.status===400);
 const f=fixture();assert.throws(()=>f.tickets.validate({ticket:'x',stage:'complete'},f.access),error=>error.status===400);
});
