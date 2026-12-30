import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runOnce} from './worker.mjs';

const root='\\\\nas\\vault\\work\\example';
const shared={threadId:'chat',root,cliVersion:'1',desktopVersion:'2',projectHash:'hash',userHash:'owner'};
const binding={...shared,deviceId:'home',taskId:'work/example',mode:'pilot',toolsVerified:true,reviewRequired:false};
const rights={profile:'wo_stage0',approval:'never',network:'restricted',cwd:root,writes:[root],restrictedReads:true};
const observation={...shared,archived:false,codex:'ready',effectiveConfigMatches:true,lastTurn:rights,
  lastSettings:rights,driftSinceVerification:false,windows:'clean'};
const user=text=>({type:'userMessage',content:[{type:'text',text}]});
const reply=text=>({type:'agentMessage',phase:'final_answer',text});
const pairs=[user('Первая'),{type:'agentMessage',phase:'commentary',text:'не передавать'},
  {type:'commandExecution',aggregatedOutput:'не передавать'},reply('Один'),user('Вторая'),reply('Два')];
test('a stopped chat sends no history and resumes only at the verified last completed turn',async()=>{
  const device={id:'home',threadId:'chat',folder:binding.taskId,projectHash:'hash',lastTurn:'before'};
  const calls=[];
  const connection={state:'disconnected',revision:1};
  const api=async(method,payload)=>{
    if(method==='poll')return {device,connection};
    calls.push({method,payload});
  };
  const turns=[{id:'before',status:'completed'},{id:'private',status:'completed',items:pairs}];
  const codex={inspect:async()=>({turns,observation,queue:[]})};
  assert.equal(await runOnce(binding,api,{}),'idle');
  assert.deepEqual(calls,[]);
  Object.assign(connection,{state:'checking',nonce:'one',revision:2});
  await runOnce(binding,api,codex);
  assert.deepEqual(calls.pop(),{method:'reconnect',payload:{nonce:'one',previous:'before',lastTurn:'private',threadId:'chat',projectHash:'hash'}});
  for(const [reason,change] of [['busy',{queue:[{}]}],['thread',{turns:turns.slice(1)}],
    ['busy',{turns:[turns[0],{id:'later',status:'inProgress'}]}],
    ['permissions',{observation:{...observation,driftSinceVerification:true}}],
    ['thread',{observation:{...observation,archived:true}}]]){
    await runOnce(binding,api,{inspect:async()=>({turns,observation,queue:[],...change})});
    const report=calls.pop();
    assert.equal(report.payload.reason,reason);
    assert.equal(report.method,'reconnect');
    assert.equal(report.payload.lastTurn,undefined);
  }
  Object.assign(connection,{state:'connected',revision:3});
  device.lastTurn='private';
  turns.push({id:'after',items:[user('new'),reply('ok')],status:'completed'});
  await runOnce(binding,api,codex);
  assert.deepEqual(calls,[{method:'sync',payload:{epoch:3,previous:'private',turnId:'after',prompt:'new',answer:'ok'}}]);
});
async function run(items,task,status='completed'){
  const calls=[];
  const device={id:'home',threadId:'chat',folder:binding.taskId,projectHash:'hash',lastTurn:'before'};
  const api=async(method,payload)=>{
    if(method==='poll')return {device,task};
    calls.push({method,payload});
  };
  const result=await runOnce(binding,api,{inspect:async()=>({observation,queue:[],
    turns:[{id:'before'},{id:'both',status,items}]})});
  return {calls,result};
}
test('two completed direct exchanges preserve order and use one native cursor without forwarding tool results',async()=>{
  assert.deepEqual((await run(pairs)).calls,[{method:'sync',payload:{previous:'before',turnId:'both',
    prompt:'1. Первая\n\n2. Вторая',answer:'1. Один\n\n2. Два'}}]);
  assert.deepEqual((await run(pairs,undefined,'inProgress')).calls,[]);
});
test('mixed, incomplete or ambiguous desktop exchanges cannot be synced as direct text',async()=>{
  for(const rows of [pairs.slice(0,-1),[...pairs,reply('extra')],[user('extra'),...pairs],
      [...pairs,{kind:'delegation'}],[...pairs,user('[WebObsidian request]'),reply('reply')],
      [...pairs,{type:'userMessage',content:[{type:'skill',name:'other'}]},reply('extra')]]){
    assert.deepEqual((await run(rows)).calls,[{method:'review',payload:{reason:'ambiguous'}}]);
  }
  const task={clientId:'client',state:'accepted',requestId:'request',prompt:'question'};
  for(const extra of [{...user('message'),clientId:'client'},user('request')]){
    assert.equal((await run([...pairs,extra,reply('reply')],task)).result,'review');
  }
});
