import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {configureSidebar,sidebarQueue} from './sidebar.mjs';
import {addMembership,nativeRecord,pathMembership,storedProfile,moveCompatibility} from './sidebar-db.mjs';
const supportedDesktop='26.1218.6710.0';
import {pinEmptyChat} from './codex.mjs';
import {selectProject,projectChoices} from './folders.mjs';

const a='thread-project-assignments',h='thread-project-membership-host-ids';
function fixture(t,first=false,localFolder){
  // TEMP may contain an 8.3 alias on hosted Windows. Desktop state requires a canonical path.
  const home=mkdtempSync(path.join(realpathSync.native(tmpdir()),'wo-sidebar-'));
  t.after(()=>rmSync(home,{force:true,recursive:true}));
  const state=path.join(home,'device'),dir=path.dirname(state);
  const save=(file,v)=>writeFileSync(file,JSON.stringify(v));
  const read=file=>JSON.parse(readFileSync(file,'utf8'));
  const pid=randomUUID(),local=randomUUID(),id=randomUUID(),chat=randomUUID();
  const root='\\\\NAS\\vault\\Test',name='Тест',log=path.join(home,'journal');
  const base={toolsVerified:true,reviewRequired:false,mode:'pilot',desktopVersion:supportedDesktop,
    origin:'https://example.test',cliVersion:'1',projectHash:'a'.repeat(64)};
  const parent={...base,deviceId:randomUUID(),threadId:randomUUID(),root:root+'\\base',taskId:'Test/base',taskRoots:['Test']};
  save(state,parent);
  save(state+'.folders',{deviceId:parent.deviceId,roots:parent.taskRoots});
  const paths=localFolder?[localFolder,root]:[root];
  const projects=[{id:pid,name,roots:paths.map(path=>({path}))}];
  const folder='Test/HR-1',group=selectProject(parent,projects,{folder,desktop:projectChoices(parent,projects)[0].choice.ref});
  const childBase={...base,...group,phase:'verified',root:root+'\\HR-1',taskId:folder};
  const owner={...childBase,deviceId:randomUUID(),threadId:randomUUID(),folderKey:randomUUID(),managedBy:parent.deviceId};
  const auto=id=>path.join(dir,'auto-'+id+'.dpapi');
  save(auto(owner.deviceId),owner);
  const child={...(first?owner:{...childBase,managedBy:owner.deviceId}),deviceId:chat,threadId:id};
  const appFile=path.join(home,'.codex-global-state.sqlite'),core=path.join(home,'state_5.sqlite');
  const withDb=(file,fn)=>{const db=new DatabaseSync(file);try{return fn(db);}finally{db.close();}};
  const settings=fn=>withDb(appFile,fn);
  const set=(k,v,scope='global')=>settings(db=>db.prepare('REPLACE INTO settings VALUES (?,?,?)').run(scope,k,JSON.stringify(v)));
  const get=(k,file=appFile)=>withDb(file,db=>JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(k).value));
  settings(db=>db.exec('CREATE TABLE settings(scope TEXT NOT NULL,key TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(scope,key)) WITHOUT ROWID'));
  set('local-projects',{[local]:{id:local,name,rootPaths:paths}});
  set('app-server-project-id-by-legacy-project-id-by-host',{['local:'+home]:{[local]:pid}});
  set('project-order',[local]);
  set('projectless-thread-ids',[]);
  set(a,{old:{projectKind:'local',projectId:'old'}});
  set(h,{old:'local'});
  const policy={type:'managed',network:'restricted',file_system:{type:'restricted',entries:[
    {access:'read',path:{type:'special',value:{kind:'minimal'}}},
    {access:'write',path:{type:'path',path:child.root}}]}};
  save(log,{});
  withDb(core,db=>{
    db.exec('CREATE TABLE projects(id,name);CREATE TABLE project_roots(project_id,path);'+
      'CREATE TABLE project_idempotency_keys(project_id,key);'+
      'CREATE TABLE threads(id,cwd,project_id,archived,rollout_path,sandbox_policy,approval_mode)');
    db.prepare('INSERT INTO projects VALUES (?,?)').run(pid,name);
    for(const dir of paths.toReversed())db.prepare('INSERT INTO project_roots VALUES (?,?)').run(pid,dir);
    db.prepare('INSERT INTO project_idempotency_keys VALUES (?,?)').run(pid,local);
    db.prepare('INSERT INTO threads VALUES (?,?,?,0,?,?,?)').run(id,child.root,pid,log,JSON.stringify(policy),'never');
    db.exec('ALTER TABLE threads ADD COLUMN name TEXT; ALTER TABLE threads ADD COLUMN title TEXT;'+
      'ALTER TABLE threads ADD COLUMN archived_at INTEGER; ALTER TABLE threads ADD COLUMN is_pinned INTEGER;'+
      'ALTER TABLE threads ADD COLUMN attached_thread_parent_id TEXT');
  });
  let running=false,version=supportedDesktop;
  const make=()=>sidebarQueue(state,read,{manual:true,home,isRunning:()=>running,version:()=>version,validate:async()=>{}});
  const toggle=mode=>configureSidebar(state,mode,read,save,()=>version);
  const queue=make();
  const enable=()=>{
    toggle('on');
    const saved=queue.stamp(child);
    save(auto(chat),saved);
    queue.linked(saved);
    return saved;
  };
  const work=()=>state+'.sidebar-'+read(state+'.sidebar').epoch;
  const drain=async(q=queue)=>{await q.drain();await q.drain();};
  return {queue,make,child,enable,toggle,drain,settings,get,set,id,chat,local,work,save,auto,home,parent,state,
    native:()=>nativeRecord(core,parent,child),
    change:sql=>withDb(core,db=>db.exec(sql)),running:v=>{running=v;},version:v=>{version=v;},
    record:{id,local,pid,name,root,log}};
}

test('only pin the exact empty Desktop placeholder and wait for writer exit before checking the actual policy',async t=>{
  const f=fixture(t,true,'\\\\NAS\\vault\\Test\\HR-1');
  const b={...f.child,phase:'prepared'};
  const ready={type:'managed',network:'restricted',file_system:{type:'restricted',entries:[
    {access:'read',path:{type:'special',value:{kind:'minimal'}}},
    {access:'write',path:{type:'path',path:b.root}}]}};
  const initial={...ready,file_system:{type:'restricted',entries:[
    {access:'read',path:{type:'special',value:{kind:'root'}}}]}};
  const change=(p,approval)=>f.change("UPDATE threads SET approval_mode='"+approval+"',sandbox_policy='"+JSON.stringify(p)+"'");
  const read=(_,target)=>storedProfile(path.join(f.home,'state_5.sqlite'),target);
  const thread={id:b.threadId,cwd:b.root,projectId:b.desktopProject,status:{type:'notLoaded'}};
  let resumed=0,mode;
  const writer=()=>({
    async init(){},
    async call(method,q){
      if(method==='account/read')return {account:{}};
      assert.equal(q.threadId,b.threadId);
      if(method==='thread/read')return {thread};
      if(method==='thread/queue/list'||method==='thread/turns/list')return {data:mode===method?[{}]:[]};
      assert.equal(method,'thread/resume');
      assert.deepEqual(q.runtimeWorkspaceRoots,[b.root]);
      assert.equal(q.cwd,b.root);
      assert.equal(q.permissions,'wo_stage0');
      assert.equal(q.approvalPolicy,'never');
      resumed++;
      return {thread,approvalPolicy:'never',activePermissionProfile:{id:'wo_stage0'},
        sandbox:{writableRoots:[b.root],networkAccess:false},runtimeWorkspaceRoots:mode==='wide'?[b.root,b.projectRoot]:[b.root]};
    },
    async close(){await new Promise(r=>setImmediate(r));if(mode==='ok')change(ready,'never');}
  });
  await pinEmptyChat(b,()=>assert.fail('already pinned'),read);
  change({...initial,network:'enabled'},'on-request');
  await assert.rejects(pinEmptyChat(b,writer,read),/permissions/);
  change(initial,'on-request');
  for(mode of ['thread/queue/list','thread/turns/list']){
    await assert.rejects(pinEmptyChat(b,writer,read),/permissions/);
  }
  assert.equal(resumed,0);
  for(mode of ['wide','not-persisted'])await assert.rejects(pinEmptyChat(b,writer,read),/permissions/);
  mode='ok';
  await pinEmptyChat(b,writer,read);
  assert.equal(read(null,b),'ready');
  assert.equal(resumed,3);
});

test('an exact HR path groups in a running Desktop with no assignment, backup or restart',async t=>{
  for(const first of [true,false]){
    const f=fixture(t,first,'\\\\NAS\\vault\\Test\\HR-1');
    f.running(true);
    const saved=f.enable();
    await f.drain();
    assert.equal(f.toggle('status').grouped,1);
    assert.equal(f.toggle('status').pending,0);
    assert.equal(f.get(a)[f.id],undefined);
    const again=f.make();
    again.resume();again.linked(saved);
    f.running(false);
    await f.drain(again);
    assert.equal(f.get(a)[f.id],undefined);
    assert.equal(readdirSync(f.work()).length,1);
    // A previous path receipt cannot be reused after a move.
    again.linked({...saved,moveId:randomUUID(),root:saved.root+'-moved'});
    assert.equal(f.toggle('status').pending,1);
    assert.equal(f.toggle('status').grouped,0);
  }
});

function assignedTask(t,first=true,exact=true){
  const f=fixture(t,first,exact?'\\\\NAS\\vault\\Test\\HR-1':undefined);
  const project={projectKind:'local',projectId:f.local};
  const folder=f.child.root;
  const scope={cwd:folder,runtimeWorkspaceRoots:[folder],projectSources:[folder]};
  const workspace='thread-workspace-state-v1:'+f.id;
  f.set(a,{...f.get(a),[f.id]:project});
  const apply=(changes={})=>f.set(workspace,{project,applied:scope,pending:scope,...changes},'electron-owner-atoms:test');
  return {...f,project,scope,workspace,apply};
}

test('exact local assignment without a per-chat host is read-only for both HR chats',async t=>{
  for(const first of [true,false]){
    const f=assignedTask(t,first);
    if(first)f.apply({applied:{...f.scope,runtimeWorkspaceRoots:[f.child.root.toLowerCase()]}});
    else f.settings(db=>db.prepare('DELETE FROM settings WHERE key=?').run(h));
    const before=readFileSync(path.join(f.home,'.codex-global-state.sqlite'));
    f.running(true);f.enable();
    assert.equal(f.toggle('status').grouped,1);
    assert.equal(f.toggle('status').pending,0);
    assert.equal(await addMembership({home:f.home,dir:f.work(),record:f.native(),guard:()=>{},
      recheck:()=>assert.fail('must not repair')}),'present');
    assert.deepEqual(readFileSync(path.join(f.home,'.codex-global-state.sqlite')),before);
    assert.deepEqual(readdirSync(f.work()),[f.chat+'.grouped']);
  }
});

test('a missing host cannot hide conflicts, other placement or broader current or future rights',t=>{
  const f=assignedTask(t),record=f.native();
  const matches=()=>pathMembership(f.home,record);
  const reject=why=>assert.throws(matches,/manual/,why);
  const foreign={...f.project,projectId:randomUUID()};
  f.apply({pending:null});
  assert.equal(matches(),true);
  for(const host of ['remote',null,'',false,{}]){
    f.set(h,{[f.id]:host});
    reject('explicit host '+host);
  }
  for(const bad of [null,[],false]){
    f.set(h,bad);reject('invalid host map');
  }
  f.set(h,{[f.id]:'local'});
  assert.equal(matches(),true);
  f.set(a,{});reject('host without assignment');
  f.set(h,{});
  for(const assignment of [foreign,{...f.project,projectKind:'remote'},{...f.project,hostId:'remote'},null]){
    f.set(a,{[f.id]:assignment});reject('assignment');
  }
  f.set(a,{[f.id]:f.project});
  for(const change of [{project:foreign},{projectMembership:foreign},{applied:null},
    {applied:{...f.scope,cwd:f.record.root}},{pending:{...f.scope,runtimeWorkspaceRoots:[f.child.root,f.record.root]}},
    {pending:{...f.scope,projectSources:[f.record.root]}},{pending:{...f.scope,cwd:f.record.root+'\\HR-2'}}]){
    f.apply(change);reject(JSON.stringify(change));
  }
  f.apply();
  f.set(f.workspace,f.get(f.workspace),'electron-owner-atoms:other');
  reject('two workspace owners');
  f.settings(db=>db.prepare('DELETE FROM settings WHERE key=?').run(f.workspace));
  for(const name of ['thread-workspace-root-hints','thread-writable-roots']){
    f.set(name,{[f.id]:[f.record.root]});reject(name);f.set(name,{});
  }
  f.set('projectless-thread-ids',[f.id]);reject('projectless');
  f.set('projectless-thread-ids',[]);
  assert.equal(matches(),true);
  f.set('app-server-project-id-by-legacy-project-id-by-host',{['local:'+f.home]:{[f.local]:randomUUID()}});
  assert.throws(matches,/desktop-project/);
});

test('a hostless assignment with only the parent folder never authorizes a repair',async t=>{
  const f=assignedTask(t,true,false);
  f.apply();f.enable();
  await f.drain();
  assert.equal(f.toggle('status').review,1);
  assert.equal(f.get(h)[f.id],undefined);
  assert.deepEqual(f.get(a)[f.id],f.project);
});

test('known and unknown builds are checked against both SQLite formats without writing',t=>{
  const f=fixture(t,true);
  const before=readFileSync(path.join(f.home,'.codex-global-state.sqlite'));
  const check=(v='26.1218.14179.0')=>moveCompatibility(v,f.home);
  assert.deepEqual(check(),{status:'ready',native:true,sidebar:true});
  assert.deepEqual(check('26.1219.1.0'),{status:'unverified-version',native:true,sidebar:true});
  assert.deepEqual(readFileSync(path.join(f.home,'.codex-global-state.sqlite')),before);
  f.settings(db=>db.exec('CREATE TRIGGER foreign_write AFTER UPDATE ON settings BEGIN DELETE FROM settings; END'));
  assert.equal(check().status,'sidebar-schema');
  f.settings(db=>db.exec('DROP TRIGGER foreign_write; ALTER TABLE settings ADD COLUMN owner TEXT'));
  assert.equal(check().status,'sidebar-schema');
  f.change('ALTER TABLE threads DROP COLUMN name');
  assert.equal(check().status,'native-schema');
});

test('the current Desktop supports enrollment, verified backup and linking with only the parent in the project',async t=>{
  const f=fixture(t,true),desktopVersion='26.1218.14179.0';
  f.version(desktopVersion);f.save(f.state,{...f.parent,desktopVersion});f.child.desktopVersion=desktopVersion;
  f.running(true);f.enable();await f.drain();
  assert.equal(f.toggle('status').pending,1);
  f.running(false);await f.drain();
  assert.equal(f.toggle('status').linked,1);
  assert.equal(f.get(a)[f.id].projectId,f.local);
  assert.equal(f.get(h)[f.id],'local');
  const backup=readdirSync(f.work()).find(x=>x.startsWith('before-'));
  assert.equal(f.get(a,path.join(f.work(),backup,'desktop.sqlite'))[f.id],undefined);
});

test('changing to another supported version cannot authorize a stale pending binding',async t=>{
  const f=fixture(t,true);
  f.enable();f.version('26.1218.14179.0');
  await f.drain();
  assert.equal(f.get(a)[f.id],undefined);
  assert.equal(f.get(h)[f.id],undefined);
});

test('a rejected native schema blocks the offline writer, even with working project queries',async t=>{
  const f=fixture(t,true);
  f.enable();
  f.change('ALTER TABLE threads DROP COLUMN name');
  await f.drain();
  assert.equal(f.get(a)[f.id],undefined);
  assert.equal(f.get(h)[f.id],undefined);
});

test('refuse any staged wider workspace before writing parent-only membership',async t=>{
  const f=fixture(t,true);
  f.set('thread-workspace-state-v1:'+f.id,{pending:{runtimeWorkspaceRoots:[f.child.root,f.record.root]}},'electron-owner-atoms:test');
  f.enable();await f.drain();
  assert.equal(f.toggle('status').review,1);
  assert.equal(f.get(a)[f.id],undefined);
});

test('an existing sidebar queue can confirm the updated exact path and refuses an unknown version',async t=>{
  for(const [version,exact] of [['26.1218.14179.0',true],['unknown',true]]){
    const f=assignedTask(t,true,exact);
    if(exact)f.apply();
    else f.set(a,{old:{projectKind:'local',projectId:'old'}});
    f.toggle('on');
    f.version(version);
    f.save(f.state,{...f.parent,desktopVersion:version});
    const saved=f.queue.stamp({...f.child,desktopVersion:version});
    f.save(f.auto(f.chat),saved);
    const before=readFileSync(path.join(f.home,'.codex-global-state.sqlite'));
    f.running(true);f.queue.linked(saved);
    const grouped=exact && version!=='unknown';
    assert.equal(f.toggle('status').grouped,Number(grouped));
    f.running(false);await f.drain();
    assert.equal(f.toggle('status').review,Number(!grouped));
    assert.deepEqual(readFileSync(path.join(f.home,'.codex-global-state.sqlite')),before);
  }
});

test('a sibling path, ambiguous path, stale index or manual choice never proves live membership',async t=>{
  for(const why of ['sibling','ambiguous','stale','manual','rights']){
    const f=fixture(t,true,'\\\\NAS\\vault\\Test\\'+(why==='sibling'?'HR-2':'HR-1'));
    const projects=f.get('local-projects');
    if(why==='ambiguous')projects.other={id:'other',rootPaths:[f.child.root]};
    if(why==='stale')projects[f.local].rootPaths.push(f.record.root+'\\HR-2');
    if(why==='manual')f.set('projectless-thread-ids',[f.id]);
    if(why==='rights')f.change("UPDATE threads SET sandbox_policy=replace(sandbox_policy,'HR-1','HR-2')");
    f.set('local-projects',projects);
    f.running(true);f.enable();
    await f.drain();
    assert.equal(f.toggle('status').grouped,0);
    assert.equal(f.get(a)[f.id],undefined);
    f.running(false);await f.drain();
    assert.equal(f.toggle('status')[why==='sibling'?'linked':'review'],1,why);
  }
});

test('mixed project sidebar requires exactly the same roots in both indexes and the original task rights',async t=>{
  for(const failure of ['none','desktop','native','rights']){
    const f=fixture(t,true,'C:\\Private');
    f.enable();
    if(failure==='desktop'){
      const all=f.get('local-projects');
      all[f.local].rootPaths[0]='C:\\Changed';
      f.set('local-projects',all);
    }
    if(failure==='native')f.change("UPDATE project_roots SET path='C:\\Changed' WHERE path='C:\\Private'");
    if(failure==='rights')f.change("UPDATE threads SET cwd='C:\\Private'");
    await f.drain();
    const ok=failure==='none';
    assert.equal(f.toggle('status')[ok?'linked':'review'],1);
    assert.equal(f.get(a)[f.id]?.projectId,ok?f.local:undefined);
  }
});

for(const first of [true,false])test((first?'folder':'additional chat')+' survives restart and links once only after exit',async t=>{
  const f=fixture(t,first);
  assert.equal(f.queue.stamp(f.child).sidebarEpoch,undefined);
  const saved=f.enable();
  assert.equal(f.queue.stamp({...f.child,projectRef:undefined}).sidebarEpoch,undefined);
  f.queue.linked(f.child);
  assert.equal(f.toggle('status').pending,1);
  f.running(true);
  await f.drain();
  assert.equal(f.get(a)[f.id],undefined);
  f.running(false);
  const restarted=f.make();
  restarted.resume();
  await f.drain(restarted);
  const backup=readdirSync(f.work()).filter(x=>x.startsWith('before-'));
  assert.equal(backup.length,1);
  const file=path.join(f.work(),backup[0],'desktop.sqlite');
  assert.deepEqual(f.get(a),{...f.get(a,file),[f.id]:{projectKind:'local',projectId:f.local}});
  assert.deepEqual(f.get(h),{...f.get(h,file),[f.id]:'local'});
  assert.equal(f.toggle('status').linked,1);
  // Crash after commit before recording the receipt.
  const base=path.join(f.work(),f.chat);
  renameSync(base+'.linked',base+'.pending');
  await f.drain(restarted);
  assert.equal(f.toggle('status').present,1);
  assert.equal(readdirSync(f.work()).filter(x=>x.startsWith('before-')).length,1);
  f.set(a,{});f.set(h,{});
  restarted.linked(saved);
  assert.equal(f.toggle('status').pending,0);
});

test('off cancels old work, enabling again never enrolls previously created threads',async t=>{
  const f=fixture(t);
  const saved=f.enable();
  f.toggle('off');
  await f.drain();
  f.toggle('on');
  f.queue.resume();f.queue.linked(saved);
  assert.equal(f.toggle('status').pending,0);
  assert.equal(f.get(a)[f.id],undefined);
});

for(const [reason,alter] of Object.entries({
  moved:f=>f.set(a,{...f.get(a),[f.id]:{projectKind:'local',projectId:randomUUID()}}),
  projectless:f=>f.set('projectless-thread-ids',[f.id]),
  host:f=>f.set(h,{...f.get(h),[f.id]:'remote'}),
  hint:f=>f.set('thread-writable-roots',{[f.id]:['C:\\']}),
  version:f=>f.version('new'),
  root:f=>f.change("UPDATE threads SET cwd='other'"),
  project:f=>f.change("UPDATE threads SET project_id='other'"),
  rights:f=>f.change("UPDATE threads SET sandbox_policy=replace(sandbox_policy,'HR-1','HR-2')"),
  archived:f=>f.change('UPDATE threads SET archived=1'),
  trigger:f=>f.settings(db=>db.exec('CREATE TRIGGER changing AFTER UPDATE ON settings BEGIN DELETE FROM settings; END')),
  review:(f,b)=>f.save(f.auto(f.chat),{...b,reviewRequired:true}),
  stale:(f,b)=>f.save(f.auto(f.chat),{...b,sidebarEpoch:randomUUID()}),
}))test('refuse '+reason+' without changing Desktop',async t=>{
  const f=fixture(t);
  alter(f,f.enable());
  const before=[f.get(a),f.get(h)];
  await f.drain();
  assert.deepEqual([f.get(a),f.get(h)],before);
  assert.equal(f.toggle('status').review,1);
  assert.equal(readdirSync(f.work()).length,1);
});

test('a concurrent write or reopening Desktop immediately before commit rolls back both records',async t=>{
  const f=fixture(t);f.enable();
  const config={home:f.home,dir:f.work(),record:f.record};
  await assert.rejects(addMembership({...config,guard:()=>{},recheck:()=>f.set('external',42)}),/changed/);
  let n=0;
  await assert.rejects(addMembership({...config,recheck:()=>{},guard:()=>{if(++n===3)throw Error('reopened');}}),/reopened/);
  assert.equal(f.get(a)[f.id],undefined);
  assert.equal(f.get(h)[f.id],undefined);
  assert.equal(f.get('external'),42);
});
