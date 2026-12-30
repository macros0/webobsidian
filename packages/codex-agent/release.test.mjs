import test from 'node:test';
import assert from 'node:assert/strict';
import {releaseWriter,recoverRelease,completedJournal,refreshDesktop,showReleased} from './release.mjs';
const supportedDesktop='26.1218.6710.0';

function example(){
  const m={peer:{threadId:'thread',id:'chat',lastTurn:'last'},
    b:{desktopVersion:supportedDesktop,root:'old',threadId:'thread',desktopProject:'project'}};
  const thread={id:'thread',name:'WebObsidian · HR · Второй',cwd:'old',status:{type:'notLoaded'},projectId:'project'};
  const row={name:thread.name,cwd:'old',project_id:'project',archived:0,matches:1,is_pinned:0};
  const calls=[];
  let entry;
  const stage={release:()=>entry,saveRelease:(id,v)=>{assert.equal(id,'chat');entry=v;},has:()=>false};
  const call=async(method,p)=>{
    if(method==='thread/read'){
      assert.deepEqual(p,{threadId:'thread',includeTurns:false});return {thread};
    }
    assert.deepEqual(p,{threadId:'thread'});
    assert.equal(method,'thread/unarchive');assert.equal(row.archived,1);
    calls.push('restore');row.archived=0;
    return {thread};
  };
  const ops={record:()=>row,stamp:async()=>'same',sleep:async()=>{},
    invoke:async(target,check)=>{
      assert.equal(target.name,thread.name);await check();assert.equal(entry?.threadId,'thread');
      calls.push('click');row.archived=1;row.archived_at=Math.floor(Date.now()/1000);
    }};
  const run=(idle=()=>{})=>releaseWriter(m,stage,call,thread,{file:'log',stamp:'same'},idle,ops);
  const recover=()=>recoverRelease(m,stage,call,ops);
  return {m,thread,row,run,recover,ops,calls,stage};
}

test('updated Desktop: release only the project row, restore and refresh by the same ID',async()=>{
  const f=example(),invoke=f.ops.invoke;
  f.m.b.desktopVersion='26.1218.14179.0';
  f.row.project_name='Пилот';f.row.project_matches=1;
  f.ops.invoke=async(target,check)=>{
    assert.deepEqual(target,{name:f.thread.name,version:'26.1218.14179.0',project:'Пилот'});
    await invoke(target,check);
  };
  await f.run();
  assert.equal(f.stage.release().restored,true);
  const opened=[];
  assert(await refreshDesktop(f.m.b,f.stage.release(),{...f.ops,open:id=>opened.push(id),
    invoke:async(target,check)=>{check();return target.project==='Пилот' && target.refresh;}}));
  assert.deepEqual(opened,['thread']);
  assert.deepEqual(f.calls,['click','restore']);
});

test('unverified build cannot open or archive a chat even with a valid record',async()=>{
  const f=example();
  f.m.b.desktopVersion='26.1218.14180.0';
  await assert.rejects(f.run(),/desktop/);
  assert.equal(await refreshDesktop(f.m.b,{done:true,name:f.row.name,threadId:'thread'},
    {...f.ops,open:()=>assert.fail('opened')}),false);
  assert.deepEqual(f.calls,[]);
});

test('a project name change after locating the row cancels the archive',async()=>{
  const f=example(),invoke=f.ops.invoke;
  Object.assign(f.row,{project_name:'Пилот',project_matches:1});
  f.ops.invoke=async(...args)=>{f.row.project_name='Другой';await invoke(...args);};
  await assert.rejects(f.run(),/desktop/);
  assert.deepEqual(f.calls,[]);
});

test('archive once, immediately restore the same ID even when the helper loses the reply',async()=>{
  for(const lose of [false,true]){
    const f=example(),invoke=f.ops.invoke;
    f.thread.cwd=f.m.b.root='\\\\nas\\hr\\task';
    f.row.cwd='\\\\?\\UNC\\NAS\\hr\\task';
    if(lose)f.ops.invoke=async(...args)=>{await invoke(...args);throw Error('timeout');};
    await f.run();assert(f.stage.release().done);assert.equal(f.row.archived,0);
    assert.equal(await f.recover(),false);
    await assert.rejects(f.run());assert.deepEqual(f.calls,['click','restore']);
  }
});

test('reject an ambiguous or changed row, archived, pinned, active or mismatched chat before invoking',async()=>{
  for(const patch of [{matches:2},{archived:1},{is_pinned:1},{name:'other'},{cwd:'new'},
      {attached_thread_parent_id:'parent'},{project_id:'unexpected'}]){
    const f=example();Object.assign(f.row,patch);
    await assert.rejects(f.run());assert.deepEqual(f.calls,[]);assert(!f.stage.release());
  }
  for(const patch of [{id:'foreign'},{name:'different'},{ephemeral:true},{status:{type:'active'}},
    {cwd:'other'},{projectId:'wrong'}]){
    const f=example();Object.assign(f.thread,patch);
    await assert.rejects(f.run());assert.deepEqual(f.calls,[]);
  }
});

test('refuse changes in activity or journal after UI lookup and after saving intent',async()=>{
  for(const change of [2,3]){
    for(const byStamp of [true,false]){
      const f=example();let n=0;
      f.ops.stamp=async()=>byStamp && n===change?'different':'same';
      await assert.rejects(f.run(()=>{if(++n===change && !byStamp)throw Error('queue');}));
      assert.deepEqual(f.calls,[]);assert.equal(f.row.archived,0);
    }
  }
  const done={type:'event_msg',payload:{type:'task_complete',turn_id:'last'}};
  assert(completedJournal([done],'last'));assert(!completedJournal([done],'different'));
  for(const type of ['task_started','turn_aborted'])assert(!completedJournal([done,{type:'event_msg',payload:{type}}],'last'));
});

test('recover a crash after archive, never restore an unrelated or later archive',async()=>{
  for(const mismatch of [null,{threadId:'different'},{turn:'earlier'},{at:Date.now()-60000}]){
    const f=example();
    f.stage.saveRelease('chat',{threadId:'thread',turn:'last',name:f.row.name,at:Date.now(),...mismatch});
    f.row.archived=1;f.row.archived_at=Date.now();
    if(mismatch){await assert.rejects(f.recover());assert.deepEqual(f.calls,[]);}
    else {assert(await f.recover());assert.deepEqual(f.calls,['restore']);assert(!await f.recover());}
  }
});

test('open restored chats sequentially and only once, respecting each auto-open switch',async()=>{
  const bindings=['first','second','disabled','not-held','wrong','unfinished'].map(deviceId=>({deviceId,threadId:'t-'+deviceId}));
  const entries=new Map(bindings.map(b=>[b.deviceId,{threadId:b.threadId,done:true,restored:true}]));
  entries.delete('not-held');entries.get('wrong').threadId='other';entries.get('unfinished').done=false;
  const stage={release:id=>entries.get(id),autoOpen:b=>b.deviceId!=='disabled',saveRelease:(id,e)=>entries.set(id,e)};
  const calls=[];
  await showReleased(bindings,stage,async b=>{
    calls.push(b.deviceId);await Promise.resolve();calls.push('end');return true;
  });
  assert.deepEqual(calls,['first','end','second','end']);
  await showReleased(bindings,stage,async()=>calls.push('duplicate'));
  assert.equal(calls.length,4);assert(!entries.get('disabled').shown);
});

test('refresh matches the restored identity at open and at confirmation',async()=>{
  const f=example();await f.run();
  const opened=[];
  const options={...f.ops,open:id=>opened.push(id),invoke:async(target,check)=>{
    assert.equal(target.refresh,true);assert.equal(target.name,f.row.name);
    check();f.row.archived=1;assert.throws(check);return true;
  }};
  assert(await refreshDesktop(f.m.b,f.stage.release(),options));
  await assert.rejects(refreshDesktop(f.m.b,f.stage.release(),options));
  assert.deepEqual(opened,['thread']);
});

test('a late archive banner can be acknowledged without a third window switch or duplicate action',async()=>{
  const f=example();await f.run();
  for(const mode of ['late','clicked','changed']){
    let opens=0,attempts=0,authorizations=0;
    const result=await refreshDesktop(f.m.b,f.stage.release(),{...f.ops,open:()=>{opens++;},
      enabled:()=>mode!=='changed'||attempts<2,
      invoke:async(target,check)=>{
        attempts++;
        if(mode==='clicked'||attempts===3){check();authorizations++;}
        return attempts===3;
      }});
    assert.equal(result,mode==='late');
    assert.equal(authorizations,mode==='changed'?0:1);
    assert.equal(opens,mode==='clicked'?1:2);
    assert.equal(attempts,mode==='changed'?2:mode==='clicked'?1:3);
  }
});

test('wait for the actual sidebar row and cap retries if Desktop is slow or auto-open changes',async()=>{
  const f=example();await f.run();
  for(const [scenario,count,expected] of [['late',2,true],['absent',2,false],['disabled',1,false]]){
    let opens=0;
    const result=await refreshDesktop(f.m.b,f.stage.release(),{...f.ops,
      enabled:()=>scenario!=='disabled'||!opens,open:()=>{opens++;},
      invoke:async()=>scenario==='late'&&opens===2});
    assert.equal(result,expected);assert.equal(opens,count);
  }
});
