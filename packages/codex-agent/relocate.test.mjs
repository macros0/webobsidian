import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {planMove,relocate,inspectMoveChats,checkMove,liveMoveCompatibility} from './relocate.mjs';
import {verifiedInventory} from './windows.mjs';
const hash=v=>createHash('sha256').update(v).digest('hex');
function setup(){
  const share='\\\\nas\\files\\vault\\',group='Тест',from=group+'/HR-100',to=group+'/Архив/HR-100';
  const base={cliVersion:'1',desktopVersion:'1',origin:'https://test',mode:'pilot',userHash:hash('user'),phase:'verified',
    reviewRequired:false,toolsVerified:true,token:'secret'};
  const parent={...base,root:share+'Тест\\Seed',taskId:'Тест/Seed',taskRoots:[group],deviceId:randomUUID(),threadId:randomUUID()};
  const old=share+from.replaceAll('/','\\'),target=share+to.replaceAll('/','\\');
  let file=Buffer.from("'"+old+"' = \"write\"\n"),tmp;
  const profile=hash(file);
  const task=randomUUID(),ref=hash('test'),state=new Map();
  const move={task,id:randomUUID(),from,to,group:ref,peers:[]};
  const store=id=>({read:()=>structuredClone(state.get(id)),write:v=>state.set(id,v)});
  for(let i=0;i<2;i++){
    const id=randomUUID(),threadId=randomUUID(),manager=i===0;
    const owner=manager?parent.deviceId:move.peers[0].id;
    const b={...base,root:old,managedBy:owner,taskId:from,deviceId:id,threadId,projectHash:profile,
      projectRef:ref,desktopProject:'project',projectRoot:share+group,probeTurn:randomUUID(),folderKey:manager?task:undefined};
    store(id).write(b);
    move.peers.push({id,threadId,profile,parent:owner,lastTurn:randomUUID(),manager});
  }
  const probes=new Map();
  let projected;
  const verified=new Map(),progress=[];
  const stage={profile:()=>projected,setProfile:p=>{projected=p;},release:()=>undefined,
    checked:id=>verified.get(id),saveChecked:(id,turn)=>verified.set(id,turn),
    progress:async n=>progress.push(n)};
  const dependencies={
    compatibility:()=>({status:'ready'}),
    io:{readFile:async()=>file,writeFile:async(_,data)=>{tmp=data;},rename:async()=>{file=tmp;}},
    inspect:async r=>{assert.equal(r,target);return {windows:'clean',projectHash:hash(file),userHash:base.userHash};},
    probe:async m=>{const turn=randomUUID();probes.set(m.b.deviceId,turn);return turn;},
    verify:async b=>{assert.equal(b.root,target);assert.equal(b.probeTurn,probes.get(b.deviceId));assert.equal(b.projectHash,hash(file));}
  };
  const run=confirm=>relocate(parent,move,store,stage,confirm,dependencies);
  return {run,store,move,parent,dependencies,probes,target,profile,progress,verified,stage};
}

test('preflight checks both chats including queues, journal boundaries and cursor drift without resuming',async()=>{
  const {move,store,parent}=setup();
  const {members}=planMove(parent,move,store);
  const [first,second]=move.peers;
  const scan=async({status='idle',turn='completed',queued=false,newer=false,event='task_complete',changed=false}={})=>{
    const queues=[];
    const call=async(method,{threadId})=>{
      const {b,peer}=members.find(m=>m.b.threadId===threadId);
      const last=peer===second;
      if(method==='thread/read')return {thread:{id:threadId,cwd:b.root,projectId:b.desktopProject,
        status:{type:last?status:'notLoaded'}}};
      if(method==='thread/turns/list')return {data:[{id:last&&newer?randomUUID():peer.lastTurn,
        status:last?turn:'completed'}]};
      assert.equal(method,'thread/queue/list');queues.push(threadId);
      return {data:last&&queued?[{}]:[]};
    };
    const result=await inspectMoveChats(members,call,{
      rows:async(t,b,watch)=>{
        watch({file:t.id,stamp:1});
        const peer=move.peers.find(p=>p.id===b.deviceId);
        return [{type:'event_msg',payload:{type:peer===second?event:'task_complete',turn_id:peer.lastTurn}}];
      },
      stamp:async id=>changed&&id===first.threadId?2:1
    });
    assert.deepEqual(queues,[first.threadId,second.threadId]);
    return result;
  };
  assert.equal(await scan(),'ready');
  assert.equal(await scan({newer:true}),'sync');
  for(const condition of [{status:'active'},{turn:'interrupted'},{turn:'inProgress'},{event:'task_started'},
    {queued:true},{changed:true},{newer:true,queued:true}])assert.equal(await scan(condition),'busy');
});

test('a late Desktop turn vetoes a previously idle move and failed local verification never grants it',async()=>{
  const {parent,move,store,profile}=setup();
  const before=move.peers.map(p=>store(p.id).read());
  const states=['ready','ready','busy'],reports=[];
  let closed=0;
  const api=async(method,report)=>{
    assert.equal(method,'move-check');reports.push(report);
    return {nonce:randomUUID()};
  };
  const deps={
    compatibility:()=>({status:'ready'}),
    files:async()=>({windows:'clean',projectHash:profile,userHash:hash('user')}),
    open:()=>({init:async()=>{},close:()=>closed++}),login:async()=>{},
    inspect:async members=>{assert.equal(members.length,2);return states.shift();}
  };
  assert.equal(await checkMove(parent,move,store,api,deps),'busy');
  assert.equal(closed,1);
  assert.deepEqual(reports.map(r=>[r.state,!!r.nonce]),[['ready',false],['ready',true],['busy',true]]);
  assert.deepEqual(move.peers.map(p=>store(p.id).read()),before);
  move.peers[1].threadId=randomUUID();
  assert.equal(await checkMove(parent,move,store,api,deps),'review');
  assert.equal(reports.at(-1).state,'review');
  assert.equal(closed,1);
});

test('a new Desktop or CLI installed during a move invalidates a compatible old snapshot',()=>{
  const v={desktopVersion:'26.1218.6710.0',cliVersion:'1'};
  for(const change of [{desktopVersion:'26.1218.14179.0'},{cliVersion:'2'}]){
    assert.throws(()=>liveMoveCompatibility(v,()=>({...v,...change})),/version/);
  }
});

test('a failed compatibility check blocks the filesystem move, including a change during confirmation',async()=>{
  for(const changed of [false,true]){
    const {parent,move,store,profile,dependencies,run,probes,target}=setup();
    const states=[];let ok=changed;
    const compatibility=()=>({status:ok?'ready':'unverified-version'});
    const result=await checkMove(parent,move,store,async(method,report)=>{
      states.push(report.state);ok=false;return {nonce:randomUUID()};
    },{compatibility,files:async()=>({windows:'clean',projectHash:profile,userHash:hash('user')}),
      open:()=>({init:async()=>{},close:()=>{}}),login:async()=>{},inspect:async()=>'ready'});
    assert.equal(result,'review');
    assert.deepEqual(states,changed?['ready','review']:['review']);
    dependencies.compatibility=compatibility;
    await assert.rejects(run(()=>assert.fail('confirmed')),/compatibility/);
    assert.equal(probes.size,0);
    assert.equal((await dependencies.inspect(target)).projectHash,profile);
  }
});

test('resume after one verified chat without repeating its probe, recheck both before confirming',async()=>{
  const {run,move,dependencies,progress,verified,store,stage,profile}=setup();
  const [a,b]=move.peers;
  const check=dependencies.verify,probe=dependencies.probe,seen=[];
  dependencies.verify=async binding=>{seen.push(binding.deviceId);await check(binding);};
  dependencies.probe=async m=>{if(m.peer.id===b.id)throw Error('offline');return probe(m);};
  await assert.rejects(run(()=>assert.fail()),/offline/);
  assert.deepEqual(progress,[0,1]);
  assert.equal(verified.size,1);
  const turn=verified.get(a.id);
  for(const p of move.peers)assert.equal(store(p.id).read().projectHash,profile);
  dependencies.probe=async m=>{assert.equal(m.peer.id,b.id);return probe(m);};
  stage.progress=async n=>{progress.push(n);if(n===1)throw Error('status offline');};
  await run(async result=>assert.deepEqual(result.turns[0],{chat:a.id,turn}));
  assert.deepEqual(seen,[a.id,a.id,b.id]);
  assert.deepEqual(progress,[0,1,0,1,2]);
});

test('a saved turn never bypasses rights verification on retry',async()=>{
  const {run,move,dependencies,verified,store,profile}=setup();
  verified.set(move.peers[0].id,randomUUID());
  dependencies.probe=()=>assert.fail('duplicate');
  dependencies.verify=async()=>{throw Error('permission changed');};
  await assert.rejects(run(()=>assert.fail()),/permission changed/);
  for(const p of move.peers)assert.equal(store(p.id).read().projectHash,profile);
});

test('rebind two chats in place and recover a lost confirmation without another probe',async()=>{
  const {run,store,move,dependencies,target,probes}=setup();
  let first;
  await assert.rejects(run(async v=>{first=v;throw Error('offline');}),/offline/);
  assert.equal(first.turns.length,2);
  dependencies.probe=()=>assert.fail('duplicate');
  await run(async v=>assert.deepEqual(v,first));
  for(const p of move.peers){
    const b=store(p.id).read();
    assert.equal(b.threadId,p.threadId);assert.equal(b.root,target);assert.equal(b.token,'secret');
    assert.equal(b.probeTurn,probes.get(p.id));
  }
});

test('wrong folder, project, thread, parent and partial verification never release the move',async()=>{
  const {run,store,move,parent,dependencies,profile}=setup();
  const reject=m=>assert.throws(()=>planMove(parent,m,store));
  reject({...move,to:'Иной/HR-100'});reject({...move,to:'Тест/../HR-100'});reject({...move,group:hash('other')});
  reject({...move,task:randomUUID()});reject({...move,peers:[...move.peers].reverse()});
  reject({...move,peers:[move.peers[0],{...move.peers[1],threadId:randomUUID()}]});
  dependencies.verify=async b=>{if(!b.folderKey)throw Error('blocked');};
  await assert.rejects(run(()=>assert.fail()),/blocked/);
  for(const p of move.peers)assert.equal(store(p.id).read().projectHash,profile);
});

test('require an exact inventory including the verified no-delegation variant',()=>{
  const compact=['apply_patch','clock','exec_command','goals','image_gen','list_mcp_resource_templates',
    'list_mcp_resources','message_user','read_mcp_resource','view_image','write_stdin'];
  assert(verifiedInventory(compact));
  assert(verifiedInventory([...compact,'list_agent_models','multi_agent_v1'].sort()));
  for(const v of [compact.slice(1),[...compact,'web'],[...compact,'multi_agent_v1'].sort(),[]])assert(!verifiedInventory(v));
});
