import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync,realpathSync} from 'node:fs';
import {tick} from './agent.mjs';
import {protect,Review,userConfigHashes} from './windows.mjs';
import {checkWorkspace} from './sidebar-db.mjs';
import {checkChat,checkProbe,prepare,checkPackage,isolationCommand} from './recovery-policy.mjs';
import {store,digest} from './recovery-store.mjs';
import {recover,reason} from './recovery.mjs';
import {requireLogin} from './codex.mjs';
import {releaseGate,serveTogether,supervise} from './supervisor.mjs';

const cliVersion='0.180.0-alpha.5.1';
function pkg(n){
  const desktopVersion='26.1218.'+n+'.0',location='C:\\Program Files\\WindowsApps\\OpenAI.Codex_'+desktopVersion+'_x64__2p2nqsd0c76g0';
  return {desktopVersion,location,exe:location+'\\app\\resources\\codex.exe',cliVersion,
    family:'OpenAI.Codex_2p2nqsd0c76g0',signature:'Store',healthy:true};
}
function config(n){
  const root=pkg(n).location+'\\app\\resources\\';
  const lines=['model = "gpt-6.2"','model_reasoning_effort = "high"',
    'notify = '+JSON.stringify([root+'notify.exe']),'[mcp_servers.node_repl]',"command = '"+root+"node_repl.exe'",
    '[mcp_servers.node_repl.env]',...['NODE_REPL_NODE_MODULE_DIRS','NODE_REPL_NODE_PATH','NODE_REPL_TRUSTED_CODE_PATHS','CODEX_CLI_PATH'].map(k=>k+" = '"+root+"tools'"),
    'BROWSER_USE_CODEX_APP_VERSION = "26.1218.'+n+'"',
    "NODE_REPL_TRUSTED_SERVICES = '"+JSON.stringify({browser:'C:/cache/plugins/cache/openai-bundled/browser/26.1218.'+n+'/scripts/browser-service.mjs'})+"'",
    "SKY_CUA_NATIVE_PIPE_DIRECTORY = '\\\\.\\pipe\\codex-computer-use-"+randomUUID()+"'"];
  return Buffer.from(lines.join('\r\n')+'\r\n');
}
function binding(n,folder){
  return {desktopVersion:pkg(n).desktopVersion,cliVersion,origin:'https://example.test',deviceId:randomUUID(),
    root:'\\\\nas\\share\\vault\\work\\'+folder,taskId:'work/'+folder,projectHash:'c'.repeat(64),
    probeTurn:randomUUID(),threadId:randomUUID(),toolsVerified:true,reviewRequired:false,mode:'pilot',
    token:randomUUID(),...userConfigHashes(config(n))};
}
const crypt=(s,decrypt)=>decrypt?Buffer.from(s,'base64').toString():Buffer.from(s).toString('base64');
function fixture(t,codec=crypt){
  const base=realpathSync.native(tmpdir());
  const dir=mkdtempSync(path.join(base,'wo-recovery-'));
  t.after(()=>{if(path.dirname(realpathSync.native(dir))===base)rmSync(dir,{recursive:true});});
  const save=(n,v)=>writeFileSync(path.join(dir,n),codec(JSON.stringify(v)));
  const a=binding(1,'HR1'),b=binding(1,'HR2');
  const child={...a,phase:'verified',token:randomUUID(),managedBy:a.deviceId,threadId:randomUUID(),deviceId:randomUUID()};
  save('device.dpapi',a);
  save('chat-'+b.deviceId+'.dpapi',b);
  save('auto-'+child.deviceId+'.dpapi',child);
  const calls=[],checks=[],probes=[];
  let version=1,bytes=config(version);
  const storage=store(dir,codec);
  const io={installed:()=>pkg(version),config:()=>bytes,persisted:()=>{},
    compatibility:()=>({status:'unverified-version',native:true,sidebar:true}),
    call:async(b,m)=>{
      calls.push(m);
      if(m==='schedule')return {links:b.deviceId===a.deviceId?[[child.deviceId,b.deviceId]]:[]};
      assert.equal(m,'poll');
      return {device:{id:b.deviceId,folder:b.taskId,threadId:b.threadId,projectHash:b.projectHash,lastTurn:b.probeTurn},task:{state:'queued'}};
    },
    inspect:async b=>{checks.push(b.threadId);return {file:b.threadId,stamp:'stamp'};},
    stamp:async()=>'stamp',probe:async(_,x,y)=>{assert.notEqual(x.root,y.root);probes.push(x.root);}};
  return {dir,storage,io,a,b,child,save,calls,checks,probes,
    async enroll(){await recover(storage,{enroll:true},io);checks.length=probes.length=calls.length=0;},
    update(){version=2;bytes=config(version);}};
}


function accountError(code=-32603,method='account/read'){
  return Object.assign(Error('sensitive backend details'),{rpcMethod:method,rpcCode:code});
}

test('one internal account error retries only the read and preserves all startup checks',async t=>{
  const f=fixture(t);
  await f.enroll();
  const inspect=f.io.inspect,progress=[];
  let requests=0;
  f.io.inspect=async (b,d,notice)=>{
    await requireLogin(async(method,params)=>{
      assert.equal(method,'account/read');
      assert.deepEqual(params,{refreshToken:false});
      if(++requests===1)throw accountError();
      return {account:{}};
    },notice);
    return inspect(b,d);
  };
  const {summary}=await recover(f.storage,{audit:true,progress:s=>progress.push(s)},f.io);
  assert.equal(requests,4);
  assert.equal(summary.accountRetries,1);
  assert.ok(Number.isInteger(summary.lastAccountWaitMs));
  assert.equal(f.calls.filter(c=>c==='poll').length,3);
  assert.equal(f.probes.length,2);
  assert.equal(summary.checked,3);
  assert.ok(progress.some(s=>s.accountRetries===1));
  assert.ok(!JSON.stringify(progress).includes('sensitive'));
});

test('no startup bypass for a failed second read, missing account, unrelated RPC or access failure',async()=>{
  for(const [err,limit] of [[accountError(),2],[accountError(-32600),1],
    [accountError(-32603,'thread/read'),1],[new Review('permissions'),1],[null,1]]){
    let calls=0;
    await assert.rejects(requireLogin(async()=>{calls++;if(err)throw err;return {account:null};},()=>{}));
    assert.equal(calls,limit);
  }
  let attempts=0;
  await assert.rejects(requireLogin(async()=>{attempts++;throw accountError();}));
  assert.equal(attempts,1);
  assert.equal(reason(accountError()),'account-internal');
  assert.equal(reason(accountError(-32600)),'account-read');
  assert.equal(reason(new Review('permissions')),'permissions');
});

function interrupted(t,n=1,codec=crypt){
  const f=fixture(t,codec),{a,save,io,storage}=f;
  const from='work/HR-42',to='work/Moved/HR-42',task=randomUUID();
  const first={...binding(1,'HR-42'),managedBy:a.deviceId,phase:'verified',folderKey:task,ungrouped:true};
  const second={...first,managedBy:first.deviceId,folderKey:undefined,deviceId:randomUUID(),threadId:randomUUID(),probeTurn:randomUUID()};
  const old=first.root,target=old.replace('HR-42','Moved\\HR-42');
  const profile=root=>Buffer.from("'"+root+"' = \"write\"\n");
  const original=profile(old),hash=digest(profile(target));
  first.projectHash=second.projectHash=digest(original);
  const move={id:randomUUID(),from,to,task,peers:[first,second].map((b,i)=>({id:b.deviceId,threadId:b.threadId,
    profile:b.projectHash,parent:b.managedBy,lastTurn:randomUUID(),manager:i===0?1:0}))};
  const name=b=>'auto-'+b.deviceId+'.dpapi';
  save('device.dpapi.folders',{deviceId:a.deviceId,roots:['work']});
  save(name(first),first);save(name(second),second);
  save('supervisor.dpapi',prepare(storage.snapshot().records,pkg(1),io.config()).baseline);
  const results=new Map(),posts=[];
  let pending=move;
  const call=io.call;
  io.compatibility=()=>({status:'ready'});
  io.call=async(b,method,body)=>{
    if(method==='moved'){
      assert.equal(b.deviceId,a.deviceId);
      assert.equal(body.id,move.id);assert.equal(body.profile,hash);
      assert.deepEqual(body.turns,move.peers.map(p=>({chat:p.id,turn:results.get(p.id)})));
      posts.push(body);pending=undefined;return {};
    }
    if(method==='move-progress')return {};
    assert.ok(!pending || method==='schedule');
    const result=await call(b,method);
    if(method==='schedule'&&b.deviceId===a.deviceId){
      result.links.push(...move.peers.map(p=>[p.id,p.parent]));
      result.move=pending;
    }
    return result;
  };
  io.persisted=bindings=>assert.ok(bindings.every(b=>b.root!==old));
  io.missing=r=>assert.equal(r,old);
  io.move={
    compatibility:io.compatibility,
    inspect:async r=>{assert.equal(r,target);return {windows:'clean',projectHash:hash,...userConfigHashes(io.config())};},
    io:{readFile:async()=>profile(target)},
    probe:async({peer},root,stage)=>{
      assert.equal(root,target);assert.equal(results.has(peer.id),false);
      stage.mark(peer.id);const id=randomUUID();results.set(peer.id,id);return id;
    },
    verify:async b=>assert.equal(b.probeTurn,results.get(b.deviceId)),
  };
  const {stage}=storage.openMove(move,()=>{});
  stage.setProfile(hash,original);
  for(const p of move.peers.slice(0,n)){
    stage.mark(p.id);const id=randomUUID();results.set(p.id,id);stage.saveChecked(p.id,id);
  }
  const restart=(opts={})=>recover(store(f.dir,codec),{resume:true,...opts},io);
  return {...f,move,results,posts,stage,restart,first,second,target,hash,name};
}

test('restart resumes only unchecked peers from disk and re-audits the whole installation',async t=>{
  const f=interrupted(t);
  const first=f.results.get(f.first.deviceId);
  const {summary}=await f.restart();
  assert.equal(f.posts.length,1);assert.equal(f.results.size,2);
  assert.equal(f.results.get(f.first.deviceId),first);
  assert.equal(summary.checked,5);assert.equal(summary.isolated,3);
  assert.equal(f.checks.length,5);
  assert.deepEqual(new Set(f.calls),new Set(['schedule','poll']));
  await f.restart();assert.equal(f.posts.length,1);
});

test('Windows supervisor retains a sanitized failure after a complete second preflight',
    {skip:process.platform!=='win32'},async t=>{
  const f=fixture(t,protect),stop=new AbortController(),starts=[];
  await f.enroll();
  const inspect=f.io.inspect;
  let first=true;
  f.io.inspect=async (b,d,notice)=>{
    if(first){
      first=false;
      await requireLogin(async()=>{throw accountError();},notice);
    }
    return inspect(b,d);
  };
  const service=async()=>{
    starts.push(JSON.parse(readFileSync(path.join(f.dir,'supervisor-status.json'),'utf8')));
    if(starts.length===2)stop.abort();
  };
  await supervise(f.dir,false,AbortSignal.any([stop.signal,AbortSignal.timeout(60000)]),
    {io:f.io,current:f.io.installed,service});
  assert.equal(starts.length,2);
  for(const s of starts){
    assert.equal(s.state,'running');
    assert.equal(s.attempt,2);
    assert.equal(s.previous.reason,'account-internal');
    assert.equal(s.previous.accountRetries,1);
    assert.equal(s.accountRetries,0);
    assert.equal(s.checked,3);
    assert.equal(s.isolated,2);
    assert.ok(!JSON.stringify(s).includes('sensitive'));
  }
  assert.equal(f.probes.length,4);
});

test('Windows supervisor starts both schedulers only after DPAPI move recovery and fresh checks',
    {skip:process.platform!=='win32'},async t=>{
  const f=interrupted(t,1,protect),stop=new AbortController(),starts=[];
  const status=()=>JSON.parse(readFileSync(path.join(f.dir,'supervisor-status.json'),'utf8'));
  const service=async file=>{
    starts.push({file:path.basename(file),status:status(),confirmed:f.posts.length});
    if(starts.length===2)stop.abort();
  };
  const timer=setInterval(()=>{if(status().state==='waiting')stop.abort();},250);
  try{
    await supervise(f.dir,false,AbortSignal.any([stop.signal,AbortSignal.timeout(90000)]),
      {io:f.io,current:f.io.installed,service});
  }finally{clearInterval(timer);}
  assert.deepEqual(starts.map(s=>s.file).sort(),['chat-'+f.b.deviceId+'.dpapi','device.dpapi']);
  for(const {status,confirmed} of starts){
    assert.equal(confirmed,1);assert.equal(status.state,'running');
    assert.equal(status.checked,5);assert.equal(status.isolated,3);
  }
  assert.equal(status().state,'stopped');
});

test('restart after either binding replacement or a lost confirmation never repeats diagnostics',async t=>{
  for(const count of [0,1,2]){
    const f=interrupted(t,2);
    for(const b of [f.first,f.second].slice(0,count)){
      f.save(f.name(b),{...b,taskId:f.move.to,root:f.target,moveId:f.move.id,projectHash:f.hash,probeTurn:f.results.get(b.deviceId)});
    }
    f.io.move.probe=async()=>assert.fail('duplicate');
    const call=f.io.call;
    f.io.call=async(...args)=>{
      const result=await call(...args);if(args[1]==='moved')throw Error('lost');return result;
    };
    await assert.rejects(f.restart(),/lost/);
    assert.equal(f.checks.length,0);
    assert.equal((await f.restart()).summary.checked,5);
    assert.equal(f.posts.length,1);
  }
});

test('restart refuses mismatched journal, altered peers, old path, unsafe target and audit-only use',async t=>{
  for(const change of [
    f=>{f.move.id=randomUUID();}, f=>{f.move.peers[1].lastTurn=randomUUID();},
    f=>{f.move.peers.pop();}, f=>{f.move.to+='-other';},
    f=>{f.stage.mark(f.second.deviceId);f.stage.saveChecked(f.second.deviceId,f.results.get(f.first.deviceId));},
    f=>{f.stage.saveRelease(f.first.deviceId,{threadId:randomUUID(),turn:f.move.peers[0].lastTurn});},
    f=>{const call=f.io.call;f.io.call=async(...args)=>({...await call(...args),moveCheck:{}});},
    f=>{const call=f.io.call;f.io.call=async(...args)=>({...await call(...args),move:f.move});},
    f=>{f.io.missing=()=>{throw Error('source exists');};},
    f=>{f.io.probe=async()=>{throw Error('isolation');};},
    f=>{f.io.compatibility=()=>({status:'unverified-version'});},
    f=>{f.stage.setProfile(f.hash,Buffer.from('bad backup'));},
    f=>{f.stage.saveChecked(f.second.deviceId,randomUUID());},
    f=>{f.io.move.io.readFile=async()=>Buffer.from('wrong profile');},
    f=>{f.audit=true;},f=>f.update(),
  ]){
    const f=interrupted(t);change(f);
    const before=f.storage.snapshot();
    await assert.rejects(f.restart({audit:!!f.audit}));
    before.unchanged();
    assert.equal(f.results.size,1);assert.equal(f.posts.length,0);assert.equal(f.checks.length,0);
  }
});

test('a concurrent binding edit after the last check cannot be acknowledged or overwritten',async t=>{
  const f=interrupted(t);
  const call=f.io.call;
  f.io.call=async(b,method,body)=>{
    if(method==='move-progress'&&body.checked===2)f.save('device.dpapi',{...f.a,reviewRequired:true});
    return call(b,method,body);
  };
  await assert.rejects(f.restart(),/changed/);
  assert.equal(f.posts.length,0);
  assert.equal(f.storage.snapshot().records.find(r=>r.name==='device.dpapi').binding.reviewRequired,true);
});

test('a failed post-move isolation probe keeps both schedulers closed until a full retry',async t=>{
  const f=interrupted(t),probe=f.io.probe;
  f.io.probe=async(...args)=>{if(f.posts.length)throw Error('isolation');await probe(...args);};
  await assert.rejects(f.restart(),/isolation/);
  assert.equal(f.posts.length,1);assert.equal(f.checks.length,0);
  f.io.probe=probe;
  assert.equal((await f.restart()).summary.checked,5);
  assert.equal(f.posts.length,1);
});

test('two managers, child, queued work and a Desktop update: enroll, dry run, migrate once, verify backup',async t=>{
  const codec=process.platform==='win32'?protect:crypt;
  const f=fixture(t,codec);
  await assert.rejects(recover(f.storage,{},f.io),/baseline/);
  await f.enroll();f.update();
  const original=f.storage.snapshot();
  await recover(f.storage,{audit:true},f.io);
  original.unchanged();
  const {summary}=await recover(f.storage,{},f.io);
  assert.equal(summary.checked,3);assert.equal(summary.isolated,2);
  assert.equal(f.checks.length,6);assert.equal(f.probes.length,4);
  assert.deepEqual(new Set(f.calls),new Set(['schedule','poll']));
  const copy=store(path.join(f.dir,summary.backup),codec).snapshot();
  assert.deepEqual(copy.records,original.records);
  const next=f.storage.snapshot();
  for(const [i,r] of next.records.entries()){
    const b=r.binding;
    assert.equal(b.desktopVersion,pkg(2).desktopVersion);
    assert.deepEqual(b,{...original.records[i].binding,desktopVersion:pkg(2).desktopVersion,...userConfigHashes(f.io.config())});
  }
  assert.equal((await recover(f.storage,{},f.io)).summary.update,false);
  next.unchanged();
});

test('supervisor checks move formats again after updates without stopping unrelated chats',async t=>{
  const f=fixture(t);
  const versions=[];
  f.io.compatibility=v=>{
    versions.push(v);
    return v===pkg(1).desktopVersion?{status:'ready',native:true,sidebar:true}:
      {status:'sidebar-schema',native:true,sidebar:false};
  };
  await f.enroll();f.update();
  const {summary}=await recover(f.storage,{},f.io);
  assert.equal(summary.moves.status,'sidebar-schema');
  assert.equal(summary.checked,3);
  assert.deepEqual([...new Set(versions)],['26.1218.1.0','26.1218.2.0']);
});

test('rejects unknown publisher, CLI, downgrade, config edits, path replacement and existing holds',async t=>{
  const f=fixture(t);
  await f.enroll();f.update();
  const s=f.storage.snapshot();
  const validate=(p=pkg(2),bytes=config(2))=>prepare(s.records,p,bytes,s.baseline);
  for(const p of [{signature:'Developer'},{healthy:false},{family:'other'},{exe:'C:\\temp\\codex.exe'}])
    assert.throws(()=>checkPackage({...pkg(2),...p}),/package/);
  assert.throws(()=>validate({...pkg(2),cliVersion:'new'}),/cli/);
  assert.throws(()=>validate(pkg(0)),/downgrade/);
  assert.throws(()=>validate(pkg(2),Buffer.concat([config(2),Buffer.from('x = 1')])),/configuration/);
  assert.throws(()=>validate(pkg(2),Buffer.from(config(2).toString().replace('notify.exe','other.exe'))),/configuration/);
  assert.throws(()=>validate(pkg(2),config(1)),/configuration/);
  s.records[0].binding.reviewRequired=true;
  assert.throws(()=>validate(),/binding/);
  s.unchanged();
});

test('server or NAS outage, move, corrupted cursor, extra child, changed files and failed probe never commit',async t=>{
  const f=fixture(t);await f.enroll();f.update();
  const s=f.storage.snapshot();
  const fail=async overrides=>{await assert.rejects(recover(f.storage,{}, {...f.io,...overrides}));s.unchanged();};
  await fail({probe:async()=>{throw Error('offline');}});
  assert.ok(!f.calls.includes('poll'));
  await fail({persisted:()=>{throw Error('workspace');}});
  await fail({call:async()=>({move:{}})});
  await fail({call:async()=>({links:[]})});
  await fail({call:async()=>({links:[[randomUUID(),f.a.deviceId]]})});
  await fail({call:async(b,m)=>m==='poll'?{device:{}}:f.io.call(b,m)});
  await fail({call:async()=>{throw Error('offline');}});
  await fail({inspect:async()=>{throw Error('permissions');}});
  await fail({stamp:async()=>'changed'});
  let n=0;
  await fail({config:()=>n++?config(3):f.io.config()});
  assert.equal(f.storage.hasPending(),false);
});

test('rollback after partial replacement and interrupted rollback refuse unrelated bytes',async t=>{
  const f=fixture(t);await f.enroll();f.update();
  const s=f.storage.snapshot(),p=prepare(s.records,pkg(2),f.io.config(),s.baseline);
  let count=0;
  await assert.rejects(f.storage.commit(s,p,async()=>{},(from,to)=>{
    if(count++)throw Error('stop');renameSync(from,to);
  }),/stop/);
  s.unchanged();assert.equal(f.storage.hasPending(),false);
  let first,original;
  await assert.rejects(f.storage.commit(s,p,async()=>{},(from,to)=>{
    if(first){writeFileSync(first,'independent');throw Error('stop');}
    first=to;original=readFileSync(from);renameSync(from,to);
  }),/changed/);
  assert.equal(readFileSync(first,'utf8'),'independent');
  assert.equal(f.storage.hasPending(),true);
  writeFileSync(first,original);
  assert.equal(store(f.dir,crypt).rollback(),true);
  s.unchanged();
});

test('chat cursor, policy and actual command results must all agree',()=>{
  const b=binding(1,'HR1'),other=binding(1,'HR2');
  const d={id:b.deviceId,folder:b.taskId,threadId:b.threadId,projectHash:b.projectHash,lastTurn:b.probeTurn};
  const rights={cwd:b.root,profile:'wo_stage0',approval:'never',network:'restricted',restrictedReads:true,writes:[b.root]};
  const o={...b,lastTurn:rights,lastSettings:rights,windows:'clean',effectiveConfigMatches:true,driftSinceVerification:false,codex:'ready',archived:false};
  const state={observation:o,turns:[{id:d.lastTurn,status:'completed'}],queue:[]};
  checkChat(b,d,state);
  assert.throws(()=>checkChat(b,d,{...state,queue:[{}]}),/busy/);
  assert.throws(()=>checkChat(b,{...d,lastTurn:randomUUID()},state),/cursor/);
  assert.throws(()=>checkChat(b,{...d,review:'permissions'},state),/server/);
  rights.writes.push(other.root);
  assert.throws(()=>checkChat(b,d,state),/permissions/);
  const cmd=isolationCommand(b,other);
  assert.equal(cmd.permissionProfile,'wo_stage0');assert.equal(cmd.cwd,b.root);
  assert.ok(cmd.command.at(-1).includes(other.root));
  assert.throws(()=>isolationCommand(b,b),/isolation/);
  for(const value of ['DENIED_5','DENIED_65'])checkProbe({exitCode:0,stdout:value});
  for(const value of ['DENIED_2','DENIED_53','READABLE',''])assert.throws(()=>checkProbe({exitCode:0,stdout:value}));
  assert.throws(()=>checkProbe({exitCode:1,stdout:'DENIED_65'}));
});

test('a pending Desktop root outside the task prevents startup',()=>{
  const b=binding(1,'HR1'),one={cwd:b.root,runtimeWorkspaceRoots:[b.root],projectSources:[b.root]};
  const state={applied:one,pending:{...one}};
  const db={prepare:()=>({get:()=>undefined,all:()=>[{value:JSON.stringify(state)}]})};
  checkWorkspace(db,b.threadId,b.root);
  state.pending.runtimeWorkspaceRoots=[b.root,binding(1,'HR2').root];
  assert.throws(()=>checkWorkspace(db,b.threadId,b.root),/manual/);
});

test('release change drains both managers before migration, same-version holds still persist',async()=>{
  let current=pkg(1);
  const gate=releaseGate(current,()=>current),events=[];
  assert.equal(gate.paused(),false);
  const run=async reason=>tick({reviewRequired:false},async m=>{events.push(m);if(m==='poll')throw new Review(reason);},
    ()=>events.push('saved'),()=>({close(){}}),undefined,gate);
  assert.equal(await run('configuration'),'review');
  assert.deepEqual(events.splice(0),['poll','saved','review']);
  current=pkg(2);
  assert.equal(await run('configuration'),'waiting');assert.deepEqual(events.splice(0),['poll']);
  await serveTogether(['a','b'],gate,async id=>{if(id==='b')await new Promise(r=>setImmediate(r));events.push(id);});
  assert.deepEqual(events,['a','b']);
  assert.equal(gate.paused(),true);
});
