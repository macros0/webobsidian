import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {plainFile,releaseQuery,supportsMoves} from './sidebar-db.mjs';
import {journalStamp,openDesktopThread,Review} from './windows.mjs';

const key=s=>s.replace(/^\\\\\?\\UNC\\/i,'\\\\').toLowerCase();
const same=(a,b)=>typeof a==='string' && typeof b==='string' && key(a)===key(b);
const held=()=>Object.assign(Error('desktop'),{writer:true});
const requireHeld=ok=>{if(!ok)throw held();};

// Identity is obtained from the local protected binding. Never use a label
// supplied in a move request. SQLite is only an independent, read-only check.
export function releaseRecord(threadId,file=path.join(homedir(),'.codex','state_5.sqlite')){
  plainFile(file);
  const db=new DatabaseSync(file,{readOnly:true,timeout:1000});
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON');
    return db.prepare(releaseQuery).get(threadId);
  }finally{db.close();}
}

// One UIA action in the signed Desktop's own window. No mouse, keystrokes,
// clipboard or selecting the chat. The subprocess cannot invoke before the
// agent has durably saved its intent and repeated the activity checks.
export async function archiveControl(target,authorize){
  const script=readFileSync(new URL('./release-desktop.ps1',import.meta.url),'utf8');
  const exe=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const child=spawn(exe,['-NoLogo','-NonInteractive','-NoProfile','-Command',script],
    {windowsHide:true,stdio:['pipe','pipe','ignore'],timeout:20000});
  child.stdin.on('error',()=>{});
  const exit=new Promise(resolve=>{
    child.once('error',()=>resolve(false));
    child.once('close',code=>resolve(code===0));
  });
  const reader=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  try{
    child.stdin.write(JSON.stringify(target)+'\n');
    const state=(await reader.next()).value;
    if(target.refresh && state==='visible')return true;
    if(target.refresh && state==='absent')return false;
    requireHeld(state==='ready');
    await authorize();
    requireHeld(child.exitCode===null && !child.killed);
    child.stdin.end(target.refresh?'refresh\n':'archive\n');
    const result=(await reader.next()).value;
    if(target.refresh && result==='absent')return false;
    requireHeld(result==='invoked' && await exit);
    return true;
  }finally{
    child.stdin.end();
    if(child.exitCode===null && !child.killed)child.kill();
    await exit;
  }
}

export function completedJournal(rows,lastTurn){
  const last=rows.findLast(r=>r.type==='event_msg' &&
    ['task_started','turn_aborted','task_complete'].includes(r.payload.type));
  return last?.payload.type==='task_complete' && last.payload.turn_id===lastTurn;
}

function identity(record,b,name){
  return record && record.name===name && same(record.cwd,b.root) &&
    (record.project_id??null)===(b.desktopProject??null);
}

// The same unique thread can appear once inside its project and once in
// Recents. Only a unique native project name can disambiguate those copies.
function rowProject(row){
  return row?.project_id && row.project_matches===1 && typeof row.project_name==='string' &&
    row.project_name.length>0 && row.project_name.length<=256 ? row.project_name : undefined;
}

// Desktop can cache the archive banner after another process restored the
// thread. Only acknowledge it in the document for this exact completed move.
export async function refreshDesktop(b,entry,{record=releaseRecord,invoke=archiveControl,open=openDesktopThread,
    enabled=()=>true}={}){
  if(!entry?.done || entry.threadId!==b.threadId || !supportsMoves(b.desktopVersion))return false;
  const project=rowProject(record(b.threadId));
  const check=()=>{
    const row=record(b.threadId);
    requireHeld(identity(row,b,entry.name) && row.matches===1 && row.archived===0 && rowProject(row)===project && enabled());
  };
  // A stale archive banner may only render after both protocol launches.
  // Probe the same window once more, without switching it or repeating a click.
  let authorized=false;
  for(let i=0;i<3 && !authorized && enabled();i++){
    check();
    if(i<2)open(b.threadId);
    if(await invoke({version:b.desktopVersion,name:entry.name,project,refresh:true},()=>{
      check();
      requireHeld(!authorized);
      authorized=true;
    }))return true;
  }
  return false;
}

export async function showReleased(bindings,stage,refresh=refreshDesktop){
  for(const b of bindings){
    const entry=stage.release(b.deviceId);
    if(!entry?.done || !entry.restored || entry.shown || entry.threadId!==b.threadId ||
       !stage.autoOpen(b))continue;
    // Even a lost acknowledgement from CT102 must not keep stealing focus.
    stage.saveRelease(b.deviceId,{...entry,shown:true});
    try{
      const fixed=await refresh(b,entry,{enabled:()=>stage.autoOpen(b)});
      console.log(fixed?'relocation desktop reopened':'relocation desktop row unconfirmed');
    }catch{console.log('relocation desktop refresh unavailable');}
  }
}

// A crash between Invoke and unarchive must not strand the chat. Only
// restore our own short-lived archive, never one already present on entry.
export async function recoverRelease(m,stage,call,{record=releaseRecord,sleep=delay}={}){
  const {peer,b}=m,entry=stage.release(peer.id);
  if(!entry || entry.done)return false;
  const {threadId}=b;
  if(entry.threadId!==threadId || entry.turn!==peer.lastTurn)throw new Review('thread');
  let row=record(threadId);
  for(let i=0;i<32 && row?.archived===0 && Date.now()<entry.at+8000;i++){
    await sleep(250);row=record(threadId);
  }
  if(!identity(row,b,entry.name))throw new Review('thread');
  if(row.archived===0){
    stage.saveRelease(peer.id,{...entry,done:true});
    return false;
  }
  const at=row.archived_at<1e12?row.archived_at*1000:row.archived_at;
  if(row.archived!==1 || !Number.isSafeInteger(at) || at<entry.at-1500 || at>entry.at+30000)
    throw new Review('thread');
  // Persist the observation separately: after an interrupted RPC the
  // native record can already be live while the UI still needs updating.
  stage.saveRelease(peer.id,{...entry,restored:true});
  const {thread}=await call('thread/unarchive',{threadId});
  row=record(threadId);
  if(thread?.id!==threadId || !identity(row,b,entry.name) || row.archived!==0)throw new Review('thread');
  stage.saveRelease(peer.id,{...entry,done:true,restored:true});
  console.log('relocation desktop restored');
  return true;
}

export async function releaseWriter(m,stage,call,thread,watch,checkIdle,
    {record=releaseRecord,invoke=archiveControl,stamp=journalStamp,sleep=delay}={}){
  const {peer,b}=m,{threadId}=b,name=thread.name;
  requireHeld(supportsMoves(b.desktopVersion) && !stage.release(peer.id) && !stage.has(peer.id) &&
    threadId===peer.threadId && thread.id===threadId && same(thread.cwd,b.root) && watch?.file &&
    typeof name==='string' && /^WebObsidian · .{1,203}$/u.test(name) && !/[\u0000-\u001f\u007f]/u.test(name));
  const project=rowProject(record(threadId));
  const check=async()=>{
    const row=record(threadId);
    requireHeld(identity(row,b,name) && row.archived===0 && row.matches===1 && rowProject(row)===project &&
      row.is_pinned===0 && row.attached_thread_parent_id==null);
    const {thread:t}=await call('thread/read',{threadId,includeTurns:false});
    requireHeld(t?.id===threadId && t.name===name && !t.ephemeral && same(t.cwd,b.root) &&
      (t.projectId??null)===(b.desktopProject??null) && ['idle','notLoaded'].includes(t.status?.type));
    await checkIdle();
    requireHeld(await stamp(watch.file)===watch.stamp);
  };
  await check();
  // Losing the UI helper's reply is not proof that the click failed.
  try{
    await invoke({version:b.desktopVersion,name,project},async()=>{
      await check();
      stage.saveRelease(peer.id,{threadId,name,turn:peer.lastTurn,at:Date.now()});
      await check();
    });
  }catch(error){
    if(!stage.release(peer.id))throw error;
  }
  requireHeld(await recoverRelease(m,stage,call,{record,sleep}));
}
