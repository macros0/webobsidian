import {randomUUID,createHash} from 'node:crypto';
import {promises as fs} from 'node:fs';
import {homedir} from 'node:os';
import {win32 as path} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {checkChild,diagnostic} from './activation.mjs';
import {localCodex,recentTurns,requireLogin,startServer,validateBinding} from './codex.mjs';
import {checkProject,profileFor,taskPath} from './folders.mjs';
import {Review,desktopThreadUrl,inspectWindows,inspectJournal,journalRows,journalStamp,validConfig} from './windows.mjs';
import {checkLocalPolicy,matchesUserConfig} from '../../scripts/codex-stage0/queue-policy.mjs';
import {completedJournal,recoverRelease,releaseWriter,showReleased} from './release.mjs';
import {moveCompatibility} from './sidebar-db.mjs';
import {installed} from './recovery.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const valid=(v,why='binding')=>{if(!v)throw new Review(why);};
const same=(a,b)=>typeof a==='string' && a.toLowerCase()===b.toLowerCase();
const one=(a,b)=>a?.length===1 && same(a[0],b);

// The target path is derived exclusively from the pinned share and local
// roots. The original bindings stay intact until every new probe passes.
export function planMove(parent,move,store){
  desktopThreadUrl(move.id);desktopThreadUrl(move.task);
  valid(!parent.managedBy && !parent.reviewRequired && parent.toolsVerified && move.peers.length>0 && move.peers.length<=50);
  const old=taskPath(parent,move.from),root=taskPath(parent,move.to);
  valid(!same(old,root) && !old.toLowerCase().startsWith(root.toLowerCase()+'\\') &&
    !root.toLowerCase().startsWith(old.toLowerCase()+'\\'));
  const ids=new Set();
  const members=move.peers.map((peer,i)=>{
    desktopThreadUrl(peer.id);desktopThreadUrl(peer.lastTurn);
    valid(!ids.has(peer.id));ids.add(peer.id);
    const file=store(peer.id),b=file.read(),leader=move.peers[0];
    validateBinding(b);
    valid(b.phase==='verified' && b.toolsVerified && !b.reviewRequired && b.token &&
      b.deviceId===peer.id && b.threadId===peer.threadId && b.managedBy===peer.parent &&
      peer.profile===leader.profile && b.projectRef===move.group &&
      (i===0?b.folderKey===move.task && peer.parent===parent.deviceId && peer.manager:
        !b.folderKey && peer.parent===leader.id && !peer.manager));
    const saved=b.moveId===move.id;
    valid(saved?b.taskId===move.to && b.root===root:b.taskId===move.from && b.root===old && b.projectHash===peer.profile);
    if(b.desktopProject)valid(move.group && b.projectRoot && [old,root].every(r=>r.toLowerCase().startsWith(b.projectRoot.toLowerCase()+'\\')));
    else valid(b.ungrouped && !move.group);
    const original=saved?{...b,root:old,taskId:move.from,projectHash:peer.profile}:b;
    return {peer,file,b,original,saved};
  });
  const leader=members[0].original;
  for(const [i,m] of members.entries())checkChild(i===0?parent:leader,m.original,m.peer.id);
  return {old,root,members};
}

function currentPackage(binding,load){
  const pkg=load();
  valid(pkg.desktopVersion===binding.desktopVersion && pkg.cliVersion===binding.cliVersion,'version');
  return pkg;
}

export function liveMoveCompatibility(binding,load=installed){
  return moveCompatibility(currentPackage(binding,load).desktopVersion);
}

function connect(binding){
  const {exe}=currentPackage(binding,installed);
  const options={cwd:homedir(),windowsHide:true,encoding:'utf8',
    env:Object.fromEntries(Object.entries(process.env).filter(([k])=>! /^(CODEX_|OPENAI_|CHATGPT_|MCP_)/i.test(k)))};
  return startServer(exe,options);
}

// Read-only: never resume a thread, claim a writer, archive, or send a probe.
// A secondary app-server may report an active Desktop turn as interrupted.
// Require the synchronized cursor AND a matching completion in the journal.
export async function inspectMoveChats(members,call,{rows=journalRows,stamp=journalStamp}={}){
  const watches=[];
  let state='ready';
  for(const {peer,b} of members){
    const {threadId}=b;
    const {thread}=await call('thread/read',{threadId,includeTurns:false});
    valid(thread.id===threadId && !thread.ephemeral && same(thread.cwd,b.root) &&
      (thread.projectId??null)===(b.desktopProject??null),'thread');
    const latest=await call('thread/turns/list',{threadId,sortDirection:'desc',limit:1});
    const turn=latest.data[0];
    if(!['idle','notLoaded'].includes(thread.status?.type) || !turn || turn.status!=='completed'){
      state='busy';continue;
    }
    if(turn.id!==peer.lastTurn){
      if(state==='ready')state='sync';
      continue;
    }
    const journal=await rows(thread,b,w=>watches.push(w));
    if(!completedJournal(journal,peer.lastTurn))state='busy';
  }
  // Collect queues last and revisit every journal so an early chat starting
  // work while a later chat is inspected invalidates the whole observation.
  for(const {b} of members){
    const page=await call('thread/queue/list',{threadId:b.threadId,limit:1});
    if(page.data.length || page.nextCursor)state='busy';
  }
  if(state!=='ready')return state;
  valid(watches.length===members.length,'verification');
  for(const w of watches)if(await stamp(w.file)!==w.stamp)return 'busy';
  return 'ready';
}

export async function checkMove(parent,move,store,api,
    {open=connect,inspect=inspectMoveChats,login=requireLogin,files=inspectWindows,compatibility=liveMoveCompatibility}={}){
  let server,nonce;
  try{
    const {old,members}=planMove(parent,move,store);
    valid(!members.some(m=>m.saved),'binding');
    const config=await files(old,false,parent.trustAreas);
    valid(config.windows==='clean' && matchesUserConfig(parent,config) &&
      members.every(m=>m.b.projectHash===config.projectHash && matchesUserConfig(m.b,config)),'configuration');
    server=open(parent);
    await server.init();await login(server.call);
    for(let i=0;i<3;i++){
      const state=await inspect(members,server.call);
      if(state==='ready')valid(compatibility(parent).status==='ready','compatibility');
      const reply=await api('move-check',{id:move.id,state,nonce});
      if(state!=='ready' || !reply.nonce)return state;
      desktopThreadUrl(reply.nonce);
      nonce=reply.nonce;
    }
  }catch(e){
    if(e.status===409)return 'expired';
    const state=e instanceof Review?'review':'offline';
    await api('move-check',{id:move.id,state,nonce}).catch(()=>{});
    return state;
  }finally{server?.close();}
}

// The probe is constant. Do not pass names, instructions or any user document
// to the model until a fresh process independently verifies the new journal.
export async function relocateThread(m,root,stage,open=connect){
  const {peer,b}=m,{threadId}=b;
  const server=open(b);
  try{
    await server.init();
    const {call}=server;
    await requireLogin(call);
    await recoverRelease(m,stage,call);
    const {config,layers}=await call('config/read',{cwd:root,includeLayers:true});
    valid(validConfig(config,root) && layers.some(l=>l.name.type==='project' && !l.disabledReason &&
      same(l.name.dotCodexFolder,path.join(root,'.codex'))),'configuration');
    const verifyThread=t=>{
      valid(t.id===threadId && !t.ephemeral && (b.desktopProject?t.projectId===b.desktopProject:t.projectId==null),'thread');
    };
    const {thread}=await call('thread/read',{threadId,includeTurns:false});
    verifyThread(thread);
    valid(same(thread.cwd,b.root)||same(thread.cwd,root),'thread');
    if(b.desktopProject){
      const {project}=await call('project/read',{projectId:b.desktopProject});
      checkProject(project,b.projectRoot,b.desktopProject,b.projectRootsHash,root);
    }
    const empty=async()=>{
      const page=await call('thread/queue/list',{threadId,limit:1});
      return !page.data.length && !page.nextCursor;
    };
    if(!await empty())throw Object.assign(Error('desktop'),{writer:true});
    const turns=await recentTurns(call,threadId,peer.lastTurn);
    valid(turns[0].status==='completed' && turns.length<=2,'thread');
    const started=stage.has(peer.id);
    if(turns.length===2){
      const users=turns[1].items.filter(i=>i.type==='userMessage');
      valid(started && same(thread.cwd,root) && users.length===1 &&
        users[0].content.length===1 && users[0].content[0].text===diagnostic,'verification');
      if(turns[1].status==='inProgress')throw Error('wait');
      valid(turns[1].status==='completed','verification');
      return turns[1].id;
    }
    valid(!started,'verification');
    let watch;
    const rows=await journalRows(thread,b,v=>{watch=v;});
    // Previous rights must be intact through the last turn. A restart can
    // leave the new settings at the tail without having started the probe.
    const last=rows.findLastIndex(x=>x.type==='turn_context');
    const transition=rows.findIndex((r,i)=>i>last && r.payload.type==='thread_settings_applied' &&
      same(r.payload.thread_settings?.cwd,root));
    const rights=inspectJournal(transition<0?rows:rows.slice(0,transition),b,peer.lastTurn);
    valid(!rights.driftSinceVerification,'permissions');
    const policy={threadId,cwd:root,permissions:'wo_stage0',approvalPolicy:'never'};
    const checkIdle=async()=>{
      const latest=await recentTurns(call,threadId,peer.lastTurn);
      valid(latest.length===1 && latest[0].status==='completed' && await empty(),'thread');
    };
    const resume=()=>call('thread/resume',{...policy,runtimeWorkspaceRoots:[root],excludeTurns:true});
    let reply;
    try{reply=await resume();}
    catch(error){
      if(!error.writer || error.rpcMethod!=='thread/resume' || stage.release(peer.id) ||
        !completedJournal(rows,peer.lastTurn))throw error;
      await releaseWriter(m,stage,call,thread,watch,checkIdle);
      // Re-read the restored thread, config, project, permissions and history
      // from scratch. A persisted release forbids another UI invocation.
      return relocateThread(m,root,stage,open);
    }
    verifyThread(reply.thread);
    valid(same(reply.thread.cwd,root) && one(reply.runtimeWorkspaceRoots,root) && one(reply.sandbox?.writableRoots,root) &&
      reply.activePermissionProfile?.id==='wo_stage0' && reply.approvalPolicy==='never' && reply.sandbox.networkAccess===false,'permissions');
    valid(reply.thread.status?.type==='idle','thread');
    await checkIdle();
    await call('thread/settings/update',policy);
    const updated=(await call('thread/read',{threadId,includeTurns:false})).thread;
    verifyThread(updated);valid(same(updated.cwd,root),'thread');
    await checkIdle();
    stage.mark(peer.id);
    const {turn}=await call('turn/start',{threadId,input:[{type:'text',text:diagnostic,text_elements:[]}]});
    for(let i=0;i<90;i++){
      await delay(1500);
      const latest=await recentTurns(call,threadId,peer.lastTurn);
      if(latest.length===2 && latest[1].id===turn.id && latest[1].status==='completed')return turn.id;
    }
    throw Error('wait');
  }finally{server.close();}
}

export async function verifyMoved(binding){
  const client=localCodex(binding);
  try{
    const {observation,turns}=await client.inspect(binding.probeTurn);
    const verdict=checkLocalPolicy(binding,observation,{...binding,state:'unsent'});
    valid(verdict.action==='checkServer' && client.idle && turns.length===1 && turns[0].id===binding.probeTurn,'verification');
  }finally{client.close();}
}

export async function relocate(parent,move,store,stage,confirm,
    {io=fs,inspect=inspectWindows,probe=relocateThread,verify=verifyMoved,compatibility=liveMoveCompatibility}={}){
  const {root,old,members}=planMove(parent,move,store);
  valid(compatibility(parent).status==='ready','compatibility');
  // Progress is informational. A missing status response must not trigger
  // a second probe or replace the final all-chat confirmation.
  const report=async n=>{
    try{await stage.progress?.(n);}catch{console.log('relocation progress unavailable');}
  };
  if(!stage.resume)await report(0);
  const inspectAll=async()=>{
    const result=await inspect(root,false,parent.trustAreas);
    valid(result.windows==='clean' && matchesUserConfig(parent,result) &&
      members.every(m=>matchesUserConfig(m.b,result)),'configuration');
    return result.projectHash;
  };
  const current=await inspectAll();
  const config=path.join(root,'.codex','config.toml');
  const bytes=await io.readFile(config);
  const profile=members[0].peer.profile;
  valid(hash(bytes)===current,'configuration');
  if(stage.resume)valid(current===stage.profile(),'configuration');
  if(current===profile){
    const changed=profileFor({root:old,projectHash:profile},root,bytes);
    // Persist the exact replacement in the encrypted move record before I/O.
    stage.setProfile(hash(changed),bytes);
    const tmp=config+'.'+randomUUID()+'.tmp';
    await io.writeFile(tmp,changed,{flag:'wx'});
    valid(hash(await io.readFile(config))===profile,'configuration');
    await io.rename(tmp,config);
  }
  const projectHash=stage.profile();
  valid(projectHash && projectHash===await inspectAll(),'configuration');
  const complete=[];
  for(const m of members){
    const recorded=stage.checked?.(m.peer.id);
    const probeTurn=m.saved?m.b.probeTurn:recorded??await probe(m,root,stage);
    desktopThreadUrl(probeTurn);
    valid(probeTurn!==m.peer.lastTurn && (!recorded || recorded===probeTurn),'verification');
    const next={...m.b,root,taskId:move.to,projectHash,probeTurn,moveId:move.id};
    checkChild(complete.length?complete[0]:parent,next,m.peer.id);
    await verify(next);
    if(!recorded && !m.saved)stage.saveChecked?.(m.peer.id,probeTurn);
    complete.push(next);
    if(!stage.resume || !recorded || complete.length===members.length)await report(complete.length);
  }
  valid(await inspectAll()===projectHash,'configuration');
  await stage.beforeWrite?.();
  for(const [i,m] of members.entries()){
    if(!m.saved){
      const current=m.file.read();
      valid(JSON.stringify(current)===JSON.stringify(m.b));
      m.file.write(complete[i]);
    }
  }
  await showReleased(complete,stage);
  await confirm({id:move.id,profile:projectHash,turns:complete.map(b=>({chat:b.deviceId,turn:b.probeTurn}))});
}
