import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,statSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {desktop,desktopThreadUrl,inspectJournal,inspectWindows,journalRows,Review} from './windows.mjs';
import {checkLocalPolicy} from '../../scripts/codex-stage0/queue-policy.mjs';
import {checkChild} from './activation.mjs';
import {addMembership,nativeRecord,pathMembership,plainFile,Refused,requireSafe,supportsMoves,moveCompatibility} from './sidebar-db.mjs';

const codexHome=path.join(homedir(),'.codex');
const directory=(state,epoch)=>state+'.sidebar-'+epoch;
const system=name=>path.join(process.env.SystemRoot,'System32',name);
const options={windowsHide:true,encoding:'utf8',timeout:8000,stdio:['ignore','pipe','ignore']};
function running(){
  const list=execFileSync(system('tasklist.exe'),['/FI','IMAGENAME eq ChatGPT.exe','/FO','CSV','/NH'],options);
  if(!list.trim())throw Error('process-list');
  return /"ChatGPT\.exe"/i.test(list);
}
function closedVersion(){
  const script="$ErrorActionPreference='Stop'; if (@(Get-Process | Where-Object { $_.ProcessName -eq 'ChatGPT' }).Count) {exit 1}; "+
    "$p=Get-AppxPackage -Name OpenAI.Codex; if ($p.IsDevelopmentMode -or [string]$p.Status -ne 'Ok' -or "+
    "[string]$p.SignatureKind -ne 'Store' -or $p.PackageFamilyName -cne 'OpenAI.Codex_2p2nqsd0c76g0') {exit 1}; $p.Version";
  return execFileSync(system('WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],options).trim();
}

function preference(state,parent,read){
  if(!existsSync(state+'.sidebar'))return;
  const pref=read(state+'.sidebar');
  if(pref.deviceId===parent.deviceId && pref.epoch){
    desktopThreadUrl(pref.epoch);
    return pref.epoch;
  }
}

export function configureSidebar(state,mode,read,save,version=()=>desktop().desktopVersion){
  const parent=read(state);
  requireSafe(!parent.managedBy && ['on','off','status'].includes(mode),'usage');
  let epoch=preference(state,parent,read);
  if(mode==='on'){
    requireSafe(parent.toolsVerified && !parent.reviewRequired && supportsMoves(parent.desktopVersion) &&
      version()===parent.desktopVersion,'version');
    epoch??=randomUUID();
    mkdirSync(directory(state,epoch),{recursive:true});
  }else if(mode==='off')epoch=undefined;
  if(mode!=='status')save(state+'.sidebar',{deviceId:parent.deviceId,epoch});
  const counts={pending:0,linked:0,present:0,grouped:0,review:0};
  if(epoch)for(const file of readdirSync(directory(state,epoch))){
    const ext=path.extname(file).slice(1);
    if(Object.hasOwn(counts,ext))counts[ext]++;
  }
  return {enabled:!!epoch,...counts};
}

function checkedBinding(state,chat,read,epoch){
  desktopThreadUrl(chat);
  const parent=read(state),areas=read(state+'.folders');
  requireSafe(!parent.managedBy && areas.deviceId===parent.deviceId && areas.roots?.length,'areas');
  parent.taskRoots=areas.roots;
  const load=id=>{
    desktopThreadUrl(id);
    return read(path.join(path.dirname(state),'auto-'+id+'.dpapi'));
  };
  const child=load(chat);
  const owner=child.folderKey?parent:load(child.managedBy);
  if(owner!==parent){
    requireSafe(owner.folderKey && owner.phase==='verified','owner');
    checkChild(parent,owner,child.managedBy);
  }
  checkChild(owner,child,chat);
  requireSafe(supportsMoves(child.desktopVersion),'version');
  requireSafe([parent,owner,child].every(b=>b.mode==='pilot' && b.toolsVerified && b.reviewRequired===false) &&
    child.phase==='verified' && child.sidebarEpoch===epoch &&
    child.projectRef && child.desktopProject && !child.ungrouped,'binding');
  return {child,parent};
}

async function verify(child,record){
  const files=await inspectWindows(child.root,false,child.trustAreas);
  const rows=await journalRows({path:record.log},child);
  const event=rows.findLast(r=>r.type==='event_msg' &&
    ['task_started','task_complete','turn_aborted'].includes(r.payload.type))?.payload;
  if(event?.type!=='task_complete')throw Error('busy');
  const rights=inspectJournal(rows,child,event.turn_id);
  const {threadId,deviceId,taskId,root,cliVersion,desktopVersion}=child;
  const result=checkLocalPolicy(child,{...files,...rights,threadId,root,cliVersion,desktopVersion,
    codex:'ready',archived:false,effectiveConfigMatches:true},{state:'unsent',threadId,deviceId,taskId});
  requireSafe(result.action==='checkServer','policy');
}

// Scope the queue to one protected opt-in generation. Only a *new* automatic
// enrollment can receive its stamp. Never discover candidates by title/path.
export function sidebarQueue(state,read,env={}){
  const {home=codexHome,isRunning=running,version=closedVersion,validate=verify}=env;
  const pref=state+'.sidebar';
  const current=()=>preference(state,read(state),read);
  let epoch,dir,timer,quiet=false,stopped=false;
  const retry=new Map();
  const checkedPaths=new Map();
  function select(id){
    epoch=id;
    dir=epoch && directory(state,epoch);
    if(dir)requireSafe(realpathSync.native(dir).toLowerCase()===dir.toLowerCase(),'directory');
  }
  function schedule(delay=3000){
    if(timer || stopped || env.manual || !dir)return;
    timer=setTimeout(async()=>{
      try{await drain();}catch{console.log('sidebar waiting');}
      finally{
        timer=undefined;
        if(dir && pending().length)schedule();
      }
    },delay);
    timer.unref();
  }
  function pending(){
    try{return readdirSync(dir).filter(f=>/^[0-9a-f-]{36}\.pending$/.test(f));}
    catch{return [];}
  }
  // Only the protected binding supplies the task, project and thread. A
  // receipt is scoped to one move. Recheck on startup and after relocation.
  function grouped(child,base){
    const file=base+'.grouped',request=base+'.pending';
    const receipt=child.threadId+'\n'+(child.moveId??'');
    const cached=checkedPaths.get(base);
    if(cached?.receipt===receipt && Date.now()<cached.next)return cached.ok;
    let ok=false;
    try{
      const {parent,child:saved}=checkedBinding(state,child.deviceId,read,epoch);
      requireSafe(saved.threadId===child.threadId && saved.root===child.root &&
        saved.moveId===child.moveId,'changed');
      const record=nativeRecord(path.join(home,'state_5.sqlite'),parent,saved);
      if(pathMembership(home,record) && current()===epoch){
        if(existsSync(request)){
          requireSafe(readFileSync(request,'utf8')===child.threadId && !existsSync(file),'request');
          renameSync(request,file);
        }else if(!existsSync(file))writeFileSync(file,child.threadId,{flag:'wx'});
        else requireSafe(readFileSync(file,'utf8')===child.threadId,'receipt');
        ok=true;
        console.log('sidebar grouped');
      }
    }catch{ /* No proof yet. The closed-Desktop path independently rechecks it. */ }
    checkedPaths.set(base,{receipt,ok,next:ok?Infinity:Date.now()+60000});
    return ok;
  }
  // Persist completion by renaming the original request. A crash between
  // SQLite commit and rename is recovered as "present", without another write.
  async function processOne(file){
    const activeDir=dir,activeEpoch=epoch;
    const chat=file.slice(0,-8),request=path.join(activeDir,file);
    const enabled=readFileSync(pref);
    if(current()!==epoch){select(undefined);return;}
    const guard=()=>{
      if(stopped || activeEpoch!==epoch || isRunning() || !readFileSync(pref).equals(enabled) ||
        !existsSync(request))throw Error('interrupted');
    };
    const core=path.join(home,'state_5.sqlite');
    const snapshot=()=>{
      const {parent,child}=checkedBinding(state,chat,read,activeEpoch);
      requireSafe(moveCompatibility(child.desktopVersion,home).status==='ready','compatibility');
      requireSafe(readFileSync(request,'utf8')===child.threadId,'request');
      return {child,record:nativeRecord(core,parent,child)};
    };
    let status;
    try{
      guard();
      const {child,record}=snapshot();
      requireSafe(version()===child.desktopVersion,'version');
      plainFile(record.log);
      const stamp=()=>statSync(record.log,{bigint:true}).mtimeNs;
      const last=stamp();
      await validate(child,record);
      const result=await addMembership({home,dir:activeDir,record,guard,recheck:()=>{
        const fresh=snapshot();
        if(JSON.stringify(fresh.record)!==JSON.stringify(record) || JSON.stringify(fresh.child)!==JSON.stringify(child) ||
          last!==stamp() || version()!==child.desktopVersion)throw Error('changed');
      }});
      status=result==='present'?'present':'linked';
      console.log('sidebar',status,status==='linked'?result:'');
    }catch(error){
      if(!(error instanceof Refused || error instanceof Review))throw error;
      status='review';
      console.log('sidebar review',error.message);
    }
    renameSync(request,path.join(path.dirname(request),chat+'.'+status));
  }
  async function drain(){
    if(!dir || stopped)return;
    if(isRunning()){quiet=false;retry.clear();return;}
    if(!quiet){quiet=true;return;}
    for(const file of pending()){
      if(!dir || stopped || isRunning())break;
      if(Date.now()<(retry.get(file)??0))continue;
      try{await processOne(file);retry.delete(file);}
      catch{retry.set(file,Date.now()+60000);console.log('sidebar waiting');}
    }
  }
  return {
    resume(){
      try{
        if(existsSync(pref))select(current());
        if(dir && pending().length)schedule();
      }catch{console.log('sidebar unavailable');}
    },
    stamp(binding){
      try{
        if(binding.projectRef && binding.desktopProject && !binding.ungrouped && existsSync(pref)){
          select(current());
          if(epoch)return {...binding,sidebarEpoch:epoch};
        }
      }catch{console.log('sidebar unavailable');}
      return binding;
    },
    linked(child){
      if(!dir || child.sidebarEpoch!==epoch || child.phase!=='verified' || child.reviewRequired)return;
      try{
        desktopThreadUrl(child.deviceId);
        desktopThreadUrl(child.threadId);
        const base=path.join(dir,child.deviceId);
        if(['linked','present','review'].some(s=>existsSync(base+'.'+s)))return;
        if(grouped(child,base))return;
        if(existsSync(base+'.grouped')){
          requireSafe(!existsSync(base+'.pending') && readFileSync(base+'.grouped','utf8')===child.threadId,'receipt');
          renameSync(base+'.grouped',base+'.pending');
        }
        if(!existsSync(base+'.pending')){
          writeFileSync(base+'.pending',child.threadId,{flag:'wx'});
          console.log('sidebar pending');
        }
        schedule();
      }catch{console.log('sidebar unavailable');}
    },
    drain,stop(){stopped=true;clearTimeout(timer);},
  };
}
