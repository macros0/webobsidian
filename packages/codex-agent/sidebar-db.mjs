// Desktop keeps sidebar membership separately from the native
// project. A native move can change cwd. Only fill in two missing UI entries.
import {DatabaseSync,backup} from 'node:sqlite';
import {createHash,randomBytes} from 'node:crypto';
import {existsSync,lstatSync,realpathSync,mkdirSync,renameSync} from 'node:fs';
import path from 'node:path';
import {homedir} from 'node:os';
import {desktopThreadUrl,policyRights} from './windows.mjs';
import {selectProject,checkProject} from './folders.mjs';

// The UI and the offline writer must both have been exercised for a build.
// Matching columns alone are never authority to click or write on a new build.
export const supportsMoves=v=>v==='26.1218.6710.0' || v==='26.1218.14179.0';
const assignments='thread-project-assignments',hosts='thread-project-membership-host-ids';
const key=s=>s.replace(/^\\\\\?\\UNC\\/i,'\\\\').toLowerCase();
export class Refused extends Error {}
export function requireSafe(ok,reason){if(!ok)throw new Refused(reason);}
export function plainFile(file){
  const stat=lstatSync(file);
  requireSafe(stat.isFile() && stat.nlink===1 && realpathSync.native(file).toLowerCase()===file.toLowerCase(),'file');
}
function open(file,readOnly=true){
  plainFile(file);
  const db=new DatabaseSync(file,{readOnly});
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1000');
  if(readOnly)db.exec('PRAGMA query_only=ON');
  return db;
}

export const releaseQuery=`SELECT t.name,t.archived,t.archived_at,t.is_pinned,t.project_id,t.cwd,t.attached_thread_parent_id,
  (SELECT count(*) FROM threads x WHERE coalesce(nullif(x.name,''),x.title)=t.name) matches,
  p.name project_name,(SELECT count(*) FROM projects q WHERE q.name=p.name) project_matches
  FROM threads t LEFT JOIN projects p ON t.project_id=p.id WHERE t.id=?`;

function sidebarLayout(db){
  const table=db.prepare("SELECT sql FROM sqlite_schema WHERE name='settings' AND type='table'").get();
  const sql=table?.sql?.toLowerCase().replace(/\s+/g,'');
  requireSafe(sql==='createtablesettings(scopetextnotnull,keytextnotnull,valuetextnotnull,primarykey(scope,key))withoutrowid' &&
    db.prepare('PRAGMA journal_mode').get().journal_mode==='delete' &&
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' OR (type='index' AND tbl_name='settings' AND sql IS NOT NULL)").get(),'schema');
}

// Inspect the actual files at recovery and again before moving. Only return
// capability flags to the status reporter, never settings, paths or names.
export function moveCompatibility(version,home=path.join(homedir(),'.codex')){
  function compatible(file,inspect){
    try{
      const db=open(path.join(home,file));
      try{inspect(db);return true;}finally{db.close();}
    }catch{return false;}
  }
  const native=compatible('state_5.sqlite',db=>{
    db.prepare(releaseQuery);
    db.prepare('SELECT rollout_path,sandbox_policy,approval_mode FROM threads');
    db.prepare('SELECT r.path,k.key FROM project_roots r JOIN project_idempotency_keys k ON r.project_id=k.project_id');
    requireSafe(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='table' AND name IN ('threads','projects','project_roots','project_idempotency_keys')").get().n===4,'schema');
  });
  const sidebar=compatible('.codex-global-state.sqlite',db=>{
    sidebarLayout(db);
    for(const k of [assignments,hosts,'local-projects','app-server-project-id-by-legacy-project-id-by-host'])
      placementMap(db,k);
    for(const k of ['projectless-thread-ids','project-order'])
      requireSafe(raw(db,k)===undefined || Array.isArray(read(db,k)),'format');
  });
  const status=!native?'native-schema':!sidebar?'sidebar-schema':!supportsMoves(version)?'unverified-version':'ready';
  return {status,native,sidebar};
}

// On this Desktop an empty thread can initially have an on-request,
// read-all placeholder even when thread/start returned the restricted profile.
// Only this specific uninitialised state can be pinned before the first turn.
export function storedProfile(file,{threadId,desktopProject,root}){
  const db=open(file);
  try{
    const t=db.prepare('SELECT cwd,project_id,archived,approval_mode,sandbox_policy FROM threads WHERE id=?').get(threadId);
    requireSafe(t && !t.archived && (t.project_id??null)===(desktopProject??null) && key(t.cwd)===key(root),'thread');
    const policy=JSON.parse(t.sandbox_policy);
    const rights=policyRights(policy);
    requireSafe(rights.network==='restricted','network');
    if(t.approval_mode==='never' && rights.restrictedReads && rights.writes.length===1 &&
      key(rights.writes[0])===key(root))return 'ready';
    const entries=policy.file_system.entries;
    requireSafe(policy.type==='managed' && policy.file_system.type==='restricted' &&
      t.approval_mode==='on-request' && entries.length===1 && entries[0].access==='read' &&
      entries[0].path.type==='special' && entries[0].path.value.kind==='root','permissions');
    return 'initial';
  }finally{db.close();}
}

// Get the legacy ID from Codex's own project mapping, never a title or a
// web-supplied ID. Check it independently against Desktop below.
export function nativeRecord(file,parent,child){
  const db=open(file);
  try{
    const pid=child.desktopProject;
    desktopThreadUrl(pid);
    const rows=db.prepare(`SELECT p.name,r.path,k.key FROM projects p
      JOIN project_roots r ON p.id=r.project_id
      JOIN project_idempotency_keys k ON k.project_id=p.id WHERE p.id=?`).all(pid);
    requireSafe(rows.length>0 && rows.every(r=>r.key===rows[0].key && r.name===rows[0].name),'project');
    const {name,key:local}=rows[0];
    desktopThreadUrl(local);
    const project={id:pid,name,roots:rows};
    const group=selectProject(parent,[project],{folder:child.taskId,desktop:child.projectRef});
    const root=group.projectRoot;
    requireSafe(root===child.projectRoot && group.projectRootsHash===child.projectRootsHash,'project');
    const {exact,rootsHash}=checkProject(project,root,pid,group.projectRootsHash,child.root);
    const t=db.prepare(`SELECT cwd,project_id,archived,rollout_path,sandbox_policy,approval_mode
      FROM threads WHERE id=?`).get(child.threadId);
    requireSafe(t?.project_id===pid && t.archived===0 && t.approval_mode==='never' &&
      key(t.cwd)===key(child.root),'thread');
    const rights=policyRights(JSON.parse(t.sandbox_policy));
    requireSafe(rights.restrictedReads && rights.network==='restricted' && rights.writes.length===1 &&
      key(rights.writes[0])===key(child.root),'permissions');
    return {id:child.threadId,local,pid,name,root,task:child.root,exact,rootsHash,
      projectRootsHash:group.projectRootsHash,log:t.rollout_path.replace(/^\\\\\?\\/,'')};
  }finally{db.close();}
}

const raw=(db,k)=>db.prepare("SELECT value FROM settings WHERE scope='global' AND key=?").get(k)?.value;
const read=(db,k)=>JSON.parse(raw(db,k)??'null');
function placementMap(db,k){
  const value=raw(db,k);
  if(value===undefined)return {};
  const map=JSON.parse(value);
  requireSafe(map && typeof map==='object' && !Array.isArray(map),'manual');
  return map;
}

// A local assignment can omit the host. A sidebar move can also stage a
// different workspace for the next turn, even while the native cwd is safe.
function checkExactPlacement(db,id,local,task){
  const a=placementMap(db,assignments),h=placementMap(db,hosts);
  const sameProject=p=>p?.projectKind==='local' && p.projectId===local &&
    (!Object.hasOwn(p,'hostId') || p.hostId==='local');
  requireSafe(!read(db,'projectless-thread-ids')?.includes(id),'manual');
  if(Object.hasOwn(a,id)){
    requireSafe(sameProject(a[id]) && (!Object.hasOwn(h,id) || h[id]==='local'),'manual');
  }else requireSafe(!Object.hasOwn(h,id),'manual');

  checkWorkspace(db,id,task,sameProject);
}

// During recovery projectless chats also need a check of any pending
// workspace. A project label can never authorize an extra filesystem root.
export function checkWorkspace(db,id,task,sameProject){
  requireSafe(!Object.hasOwn(placementMap(db,'thread-workspace-root-hints'),id) &&
    !Object.hasOwn(placementMap(db,'thread-writable-roots'),id),'manual');
  // Owner-scoped, unlike the global maps above. Never pick an arbitrary
  // owner's row. Chats grouped by their original folder can have no row.
  const rows=db.prepare('SELECT value FROM settings WHERE key=? LIMIT 2').all('thread-workspace-state-v1:'+id);
  if(!rows.length)return;
  requireSafe(rows.length===1,'manual');
  const state=JSON.parse(rows[0].value);
  const here=p=>typeof p==='string' && key(p)===key(task);
  const one=paths=>Array.isArray(paths) && paths.length===1 && here(paths[0]);
  const confined=w=>here(w?.cwd) && one(w.runtimeWorkspaceRoots) && one(w.projectSources);
  requireSafe((!sameProject || (sameProject(state?.project) &&
    (state.projectMembership==null || sameProject(state.projectMembership)))) &&
    confined(state.applied) && (state.pending==null || confined(state.pending)),'manual');
}

export function checkWorkspaces(file,bindings){
  const db=open(file);
  try{
    db.exec('BEGIN');
    for(const b of bindings)checkWorkspace(db,b.threadId,b.root);
  }finally{db.close();}
}

function membership(db,home,{id,local,pid,name,root,projectRootsHash,task,rootsHash}){
  const projects=read(db,'local-projects'),project=projects?.[local];
  const mapping=read(db,'app-server-project-id-by-legacy-project-id-by-host')?.['local:'+home];
  requireSafe(project?.id===local && project.name===name && Array.isArray(project.rootPaths) && mapping?.[local]===pid &&
    Object.values(mapping).filter(x=>x===pid).length===1 && read(db,'project-order')?.includes(local),'desktop-project');
  const match=checkProject({id:local,roots:project.rootPaths.map(path=>({path}))},root,local,projectRootsHash,task);
  requireSafe(!task || match.rootsHash===rootsHash,'desktop-roots');
  if(task)requireSafe(!Object.entries(projects).some(([other,p])=>other!==local &&
    p.rootPaths?.some(dir=>key(dir)===key(task))),'ambiguous');
  if(match.exact){
    checkExactPlacement(db,id,local,task);
    return {present:true,exact:true};
  }
  const a=read(db,assignments),h=read(db,hosts),none=read(db,'projectless-thread-ids');
  requireSafe(a && h && !Array.isArray(a) && !Array.isArray(h) && Array.isArray(none) &&
    JSON.stringify(a)===raw(db,assignments) && JSON.stringify(h)===raw(db,hosts) &&
    Object.keys(h).some(k=>h[k]==='local' && a[k]?.projectKind==='local'),'format');
  requireSafe(!none.includes(id),'manual');
  // A stale local workspace (even one staged for the next turn) can widen
  // access on reopening. Do not repair through a competing project selection.
  checkWorkspace(db,id,task,p=>p?.projectKind==='local' && p.projectId===local &&
    (!Object.hasOwn(p,'hostId') || p.hostId==='local'));
  const present=Object.hasOwn(a,id) || Object.hasOwn(h,id);
  requireSafe(!present || (a[id]?.projectKind==='local' && a[id].projectId===local && h[id]==='local'),'manual');
  return {a,h,present};
}

// Read-only while the app is running. The app groups by cwd itself.
export function pathMembership(home,record){
  if(!record.exact)return false;
  const db=open(path.join(home,'.codex-global-state.sqlite'));
  try{
    db.exec('BEGIN');
    return membership(db,home,record).exact===true;
  }finally{db.close();}
}

function fingerprint(db){
  const hash=createHash('sha256');
  for(const row of db.prepare('SELECT scope,key,value FROM settings ORDER BY scope,key').iterate())
    hash.update(JSON.stringify([row.scope,row.key,row.value]));
  return hash.digest('hex');
}
function integrity(db){
  sidebarLayout(db);
  requireSafe(db.prepare('PRAGMA quick_check').get().quick_check==='ok','schema');
}

// Never keep the exclusive lock while backing up, touching the NAS, or
// opening the second database. Detect a restart/change across the backup.
export async function addMembership({home,dir,record,guard,recheck}){
  const file=path.join(home,'.codex-global-state.sqlite');
  guard();
  const source=open(file);
  let prior,dest;
  try{
    integrity(source);
    if(membership(source,home,record).present)return 'present';
    prior=fingerprint(source);
    // Reuse a verified snapshot for an unchanged retry (e.g. Desktop reopened).
    const snapshot=path.join(dir,'before-'+prior.slice(0,24));
    if(!existsSync(snapshot))mkdirSync(snapshot);
    requireSafe(realpathSync.native(snapshot).toLowerCase()===snapshot.toLowerCase(),'backup-path');
    dest=path.join(snapshot,'desktop.sqlite');
    if(!existsSync(dest)){
      // Leave space for SQLite's -journal suffix under Windows MAX_PATH.
      const tmp=path.join(snapshot,randomBytes(8).toString('hex'));
      await backup(source,tmp);
      const copy=open(tmp);
      try{
        integrity(copy);
        if(fingerprint(copy)!==prior)throw Error('changed');
      }finally{copy.close();}
      renameSync(tmp,dest);
    }
  }finally{source.close();}
  const copy=open(dest);
  try{
    integrity(copy);
    if(fingerprint(copy)!==prior)throw Error('changed');
  }finally{copy.close();}
  await recheck();
  guard();
  const db=open(file,false);
  try{
    db.exec('BEGIN EXCLUSIVE');
    try{
      integrity(db);
      if(fingerprint(db)!==prior)throw Error('changed');
      const {id,local}=record;
      const {a,h,present}=membership(db,home,record);
      requireSafe(!present,'manual');
      const write=db.prepare("UPDATE settings SET value=? WHERE scope='global' AND key=? AND value=?");
      const nextA=JSON.stringify({...a,[id]:{projectKind:'local',projectId:local}});
      const nextH=JSON.stringify({...h,[id]:'local'});
      requireSafe(write.run(nextA,assignments,JSON.stringify(a)).changes===1,'assignment');
      requireSafe(write.run(nextH,hosts,JSON.stringify(h)).changes===1,'host');
      requireSafe(raw(db,assignments)===nextA && raw(db,hosts)===nextH &&
        membership(db,home,record).present,'readback');
      integrity(db);
      guard();
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
  }finally{db.close();}
  return path.basename(path.dirname(dest));
}
