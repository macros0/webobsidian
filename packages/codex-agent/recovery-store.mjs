import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {existsSync,readFileSync,readdirSync,mkdirSync,renameSync,writeFileSync,realpathSync,lstatSync} from 'node:fs';
import {protect,desktopThreadUrl} from './windows.mjs';
import {plainFile} from './sidebar-db.mjs';
import {requireCheck} from './recovery-policy.mjs';

export const baselineFile='supervisor.dpapi';
const marker='supervisor.transaction';
const bindingFile=/^(?:device|(?:auto|chat)-[a-f0-9-]{36})\.dpapi$/;
const names=dir=>readdirSync(dir).filter(n=>/^(?:device|(?:auto|chat)-.*)\.dpapi$/i.test(n)).sort();
export const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=f=>{plainFile(f);return readFileSync(f,'utf8');};
// Bind a local diagnostic to the exact batch, including the last synchronized
// turn of each chat. A move ID alone is insufficient to authorize a restart.
export function moveKey(m){
  return digest(JSON.stringify([m.id,m.task,m.from,m.to,m.group,
    m.peers.map(p=>[p.id,p.parent,p.manager,p.threadId,p.lastTurn,p.profile])]));
}
function directory(dir){
  requireCheck(lstatSync(dir).isDirectory()&&realpathSync.native(dir).toLowerCase()===dir.toLowerCase(),'directory');
}
function create(f,data){
  writeFileSync(f,data,{flag:'wx',flush:true});
  requireCheck(read(f)===data,'backup');
}

export function store(dir,crypt=protect){
  directory(dir);
  const local=name=>path.join(dir,name);
  const encode=v=>crypt(JSON.stringify(v));
  const decode=bytes=>JSON.parse(crypt(bytes,true));
  const baseline=local(baselineFile),pending=local(marker);
  function openMove(move,api,{resume=false,autoOpen}={}){
    desktopThreadUrl(move.id);
    const file=local('move-'+move.id+'.dpapi'),key=moveKey(move);
    let raw=existsSync(file)?read(file):null;
    requireCheck(!resume||raw,'move-journal');
    const data=raw?decode(raw):{id:move.id,key,started:[]};
    requireCheck(data.id===move.id&&data.key===key,'move-journal');
    const unchanged=()=>requireCheck((existsSync(file)?read(file):null)===raw,'changed');
    const replace=(target,value,check)=>{
      const tmp=target+'.'+randomUUID(),bytes=encode(value);
      create(tmp,bytes);check();renameSync(tmp,target);return bytes;
    };
    const save=()=>{raw=replace(file,data,unchanged);};
    const child=id=>{
      desktopThreadUrl(id);
      const name=local('auto-'+id+'.dpapi');
      let prior;
      return {
        read:()=>{prior=read(name);return decode(prior);},
        write:b=>replace(name,b,()=>requireCheck(read(name)===prior,'changed')),
      };
    };
    const stage={
      resume,autoOpen:autoOpen??(b=>{
        desktopThreadUrl(b.deviceId);
        const pref=local('auto-'+b.deviceId+'.dpapi.auto-open');
        if(!existsSync(pref))return b.autoOpen===true;
        const value=decode(read(pref));
        return value.deviceId===b.deviceId&&value.enabled===true;
      }),
      has:id=>data.started.includes(id),
      mark:id=>{data.started.push(id);save();},
      checked:id=>data.verified?.[id],
      saveChecked:(id,turn)=>{(data.verified??={})[id]=turn;save();},
      progress:checked=>api('move-progress',{id:move.id,checked}),
      release:id=>data.releases?.[id],
      saveRelease:(id,entry)=>{(data.releases??={})[id]=entry;save();},
      setProfile:(profile,previous)=>{data.profile=profile;data.backup=previous.toString('base64');save();},
      profile:()=>data.profile,
    };
    return {stage,child,data,unchanged};
  }
  function snapshot(){
    const files=names(dir),observed=new Map();
    const take=n=>{
      const bytes=read(local(n));
      observed.set(n,digest(bytes));
      return decode(bytes);
    };
    const records=files.map(name=>{
      requireCheck(bindingFile.test(name),'filename');
      const binding=take(name);
      const filename=binding.managedBy?'auto-'+binding.deviceId+'.dpapi':'chat-'+binding.deviceId+'.dpapi';
      requireCheck(filename===name || !binding.managedBy && name==='device.dpapi','filename');
      const folderName=name+'.folders';
      let folders;
      if(!binding.managedBy&&existsSync(local(folderName))){
        const policy=take(folderName);
        requireCheck(policy.deviceId===binding.deviceId && Array.isArray(policy.roots),'roots');
        folders=policy.roots;
      }
      return {name,binding,folders};
    });
    const enrolled=existsSync(baseline)?take(baselineFile):null;
    function unchanged(){
      requireCheck(isDeepStrictEqual(names(dir),files)&&existsSync(baseline)===!!enrolled,'changed');
      for(const {name,binding} of records)if(!binding.managedBy)
        requireCheck(existsSync(local(name+'.folders'))===observed.has(name+'.folders'),'changed');
      for(const [name,sum] of observed)requireCheck(digest(read(local(name)))===sum,'changed');
    }
    return {records,baseline:enrolled,unchanged,observed};
  }

  // The marker is created before the first replacement and removed by a
  // same-volume rename only after every replacement was verified. Resume a
  // rollback after a crash, never overwrite a third, independently edited value.
  function rollback(){
    if(!existsSync(pending))return false;
    const {folder,entries}=decode(read(pending));
    requireCheck(/^recovery-[0-9a-f-]{36}$/.test(folder)&&Array.isArray(entries)&&entries.length,'transaction');
    const backup=local(folder);
    directory(backup);
    for(const {name,from,to} of entries){
      requireCheck(bindingFile.test(name)||name===baselineFile,'transaction');
      requireCheck(digest(read(path.join(backup,name)))===from,'backup');
      const current=digest(read(local(name)));
      requireCheck(current===from||current===to,'changed');
    }
    for(const {name,from,to} of entries){
      if(digest(read(local(name)))===from)continue;
      const tmp=path.join(backup,randomUUID());
      create(tmp,read(path.join(backup,name)));
      requireCheck(digest(read(tmp))===from && digest(read(local(name)))===to,'changed');
      renameSync(tmp,local(name));
    }
    renameSync(pending,path.join(backup,'rolled-back.dpapi'));
    return true;
  }

  async function commit(snap,plan,recheck,replace=renameSync){
    requireCheck(!existsSync(pending),'transaction');
    snap.unchanged();
    if(!snap.baseline){
      requireCheck(!plan.update,'baseline');
      const tmp=local('enroll-'+randomUUID());
      create(tmp,encode(plan.baseline));
      requireCheck(isDeepStrictEqual(decode(read(tmp)),plan.baseline),'backup');
      await recheck();
      snap.unchanged();
      renameSync(tmp,baseline);
      return;
    }
    if(!plan.update){await recheck();snap.unchanged();return;}
    const folder='recovery-'+randomUUID(),backup=local(folder);
    mkdirSync(backup);directory(backup);
    const entries=[];
    const values=[...snap.records.map(({name},i)=>[name,plan.bindings[i]]),[baselineFile,plan.baseline]];
    for(const [name,value] of values){
      const original=read(local(name)),from=snap.observed.get(name);
      requireCheck(digest(original)===from,'changed');
      create(path.join(backup,name),original);
      const staged=path.join(backup,name+'.new');
      const bytes=encode(value);
      create(staged,bytes);
      requireCheck(isDeepStrictEqual(decode(read(staged)),value),'backup');
      entries.push({name,from,to:digest(bytes)});
    }
    const manifest=path.join(backup,'prepared.dpapi');
    create(manifest,encode({folder,entries}));
    await recheck();
    snap.unchanged();
    renameSync(manifest,pending);
    try{
      for(const {name,from,to} of entries){
        const staged=path.join(backup,name+'.new');
        requireCheck(digest(read(local(name)))===from && digest(read(staged))===to,'changed');
        replace(staged,local(name));
        requireCheck(digest(read(local(name)))===to,'changed');
      }
      renameSync(pending,path.join(backup,'committed.dpapi'));
      return folder;
    }catch(error){rollback();throw error;}
  }
  return {snapshot,rollback,commit,openMove,hasPending:()=>existsSync(pending)};
}
