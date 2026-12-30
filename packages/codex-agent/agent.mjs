import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { localCodex, enroll, prepareSibling, linkSibling } from './codex.mjs';
import { runOnce } from './worker.mjs';
import { desktopThreadUrl, deviceApi, protect, Review } from './windows.mjs';
import { activateChat, attachExisting, checkChild } from './activation.mjs';
import { allowedName } from './folders.mjs';
import { configureSidebar, sidebarQueue } from './sidebar.mjs';
import { scheduler } from './scheduler.mjs';
import { checkMove, relocate } from './relocate.mjs';
import { store } from './recovery-store.mjs';

export async function tick(binding,api,persist,createAdapter = localCodex,onPlan,gate) {
  let codex;
  const report = async reason => {
    // Let the supervisor drain both trees before validating a new Store
    // package. Never clear a hold, or suppress a profile/permission failure.
    if(!binding.reviewRequired && (reason==='version'||reason==='configuration') &&
        gate?.paused(true))return 'waiting';
    if (!binding.reviewRequired) {
      binding.reviewRequired = true;
      binding.reason = reason;
      persist(binding);
    }
    await api('review',{reason});
    return 'review';
  };
  if (binding.reviewRequired) return report(binding.reason);
  try {
    codex = createAdapter(binding);
    let plan;
    const send = async (method,body) => {
      if(method==='review')return report(body.reason);
      const result=await api(method,body);
      if(method==='poll')plan=result.catalog?{children:[],...result.activation,catalog:true}:result.activation;
      return result;
    };
    const status=await runOnce(binding,send,codex);
    if(status!=='review' && onPlan && plan){
      // An enrollment failure should never put the parent's existing chat on hold.
      try{return await onPlan(plan,status,codex) ?? status;}
      catch(error){
        console.log('activation waiting',error.rpcMethod || error.status || (error instanceof Review ? 'verification' : 'local'));
        return 'activation-wait';
      }
    }
    return status;
  } catch (e) {
    if (e instanceof Review) return report(e.message);
    throw e;
  } finally { codex?.close(); }
}

const readLocal = file => JSON.parse(protect(readFileSync(file,'utf8'),true));
function saveLocal(file,value) {
  const tmp = file + '.' + randomUUID();
  writeFileSync(tmp,protect(JSON.stringify(value)),{flag:'wx'});
  renameSync(tmp,file);
}

// Keep the switch separate so toggling it never overwrites a concurrent
// permission hold. Missing preferences on old bindings retain manual opening.
function enabled(state,binding) {
  try {
    const preference = readLocal(state + '.auto-open');
    return preference.deviceId === binding.deviceId && preference.enabled === true;
  } catch (e) {
    return e.code === 'ENOENT' && binding.autoOpen === true;
  }
}

function childStore(state,chat,sidebar){
  desktopThreadUrl(chat);
  const file=path.join(path.dirname(state),'auto-'+chat+'.dpapi');
  return {
    file,exists:()=>existsSync(file),read:()=>readLocal(file),
    create:value=>writeFileSync(file,protect(JSON.stringify(sidebar?.stamp(value)??value)),{flag:'wx'}),
    write:value=>saveLocal(file,value),
  };
}

// Only run mode services automatic children. Each uses its own token, cursor
// and review flag. They share the parent's scheduler, including after restart.
async function serviceChild(parent,state,chat,managers,sidebar){
  const local=childStore(state,chat);
  const child=local.read();
  checkChild(parent,child,chat);
  if(child.phase!=='verified' || !child.token)throw new Review('binding');
  const auto=()=>enabled(local.file,child);
  const current={...child,autoOpen:auto()},api=deviceApi(child.origin,child.token);
  if(child.folderKey && !managers.has(chat))managers.set(chat,coordinator(local.file,serviceChild,activateChat,sidebar));
  const result=await tick(current,api,local.write,b=>localCodex(b,auto),
    child.folderKey?(...args)=>managers.get(chat)(current,api,...args):undefined);
  // Recover a lost finish response only after the server lists the verified child.
  if(result==='idle')sidebar?.linked(child);
  return result;
}

export function coordinator(state,service=serviceChild,activate=activateChat,sidebar){
  const active=new Map(),due=new Map(),managers=new Map();
  const searching=new Set();
  let nextCatalog=0,lastCatalog;
  return async (parent,api,plan,status,codex)=>{
    if((parent.managedBy && !parent.folderKey) || parent.reviewRequired)return;
    const order=plan.children.toSorted((a,b)=>(due.get(a)??0)-(due.get(b)??0));
    // Reserve at most one slot for an active direct lookup. Leave the other
    // two in ordinary due-time order, including for newly linked chats.
    const first=order.findIndex(chat=>searching.has(chat) && !active.has(chat) && (due.get(chat)??0)<=Date.now());
    if(first>0)order.unshift(...order.splice(first,1));
    for(const chat of order){
      desktopThreadUrl(chat);
      if(active.size>=3)break;
      if(active.has(chat) || (due.get(chat)??0)>Date.now())continue;
      const promise=service(parent,state,chat,managers,sidebar).then(result=>{
        if(result!=='idle')console.log('child '+result);
        return result;
      }).catch(()=>{console.log('child waiting');return 'wait';});
      active.set(chat,promise);
      void promise.then(result=>{
        active.delete(chat);
        if(result==='desktop-memory')searching.add(chat);else searching.delete(chat);
        due.set(chat,Date.now()+(result==='idle'?15000:result==='review'?120000:0));
      });
    }
    if(plan.catalog && !parent.managedBy && Date.now()>=nextCatalog){
      nextCatalog=Date.now()+60000;
      try{
        const choices=parent.taskRoots?.length?await codex.catalog(parent):[];
        const encoded=JSON.stringify(choices);
        if(encoded!==lastCatalog){
          await api('catalog',{choices});
          lastCatalog=encoded;
        }
      }catch{console.log('catalog waiting');}
    }
    if(plan.next && status==='idle'){
      const store=childStore(state,plan.next.chat,sidebar);
      const result=await activate(parent,plan.next,api,codex,store);
      if(result==='linked' && sidebar)sidebar.linked(store.read());
      console.log('activation '+result);
      return 'activation-'+result;
    }
    if(active.size){
      const results=await Promise.all(active.values());
      if(status==='idle' && results.includes('desktop-memory'))return 'desktop-memory';
      if(status==='idle' && results.some(v=>!['idle','review'].includes(v)))return 'managed';
    }
  };
}

// Re-read the encrypted bytes on every lookup, including opt-out changes.
// Keep only process-local copies, never serve a changed file from the cache.
export function cachedReader(decode){
  const cache=new Map();
  return file=>{
    const bytes=readFileSync(file,'utf8');
    let item=cache.get(file);
    if(!item || item.bytes!==bytes){
      item={bytes,value:decode(bytes)};
      cache.set(file,item);
    }
    return structuredClone(item.value);
  };
}

export async function scheduled(state,sidebar,gate){
  const read=cachedReader(bytes=>JSON.parse(protect(bytes,true)));
  const root=read(state),managers=new Map();
  if(root.reviewRequired)return false;
  function local(chain){
    let file=state,binding=read(state);
    if(binding.deviceId!==root.deviceId || binding.origin!==root.origin || binding.managedBy)throw new Review('binding');
    const policy=existsSync(state+'.folders')?read(state+'.folders'):undefined;
    binding.taskRoots=policy?.deviceId===binding.deviceId?policy.roots:[];
    for(const id of chain){
      if(binding.reviewRequired || (binding.managedBy && !binding.folderKey))throw new Review('binding');
      file=childStore(state,id,sidebar).file;
      const child=read(file);
      checkChild(binding,child,id);
      if(child.phase!=='verified' || !child.token)throw new Review('binding');
      binding=child;
    }
    const send=deviceApi(binding.origin,binding.token);
    const api=async(method,body)=>{
      if(gate && ['begin','provision','chat-code','activate','model-claim'].includes(method) &&
          gate.paused(true))throw Error('updating');
      return send(method,body);
    };
    return {file,binding,api};
  }
  async function heartbeat(chain){
    const {binding,api}=local(chain);
    if(binding.reviewRequired)return true;
    const {device,task,activation,preferences,connection}=await api('poll');
    return !!(task || device.review || connection?.state==='checking' || (device.waiting && (!connection||connection.state==='connected')) || device.id!==binding.deviceId ||
      device.folder!==binding.taskId || device.threadId!==binding.threadId ||
      device.projectHash!==binding.projectHash || activation?.next || preferences?.requested || preferences?.refresh);
  }
  async function service(chain){
    const {file,binding,api}=local(chain);
    const auto=()=>enabled(file,binding);
    const current={...binding,autoOpen:auto()};
    let client;
    const result=await tick(current,api,value=>{
      const {taskRoots,...saved}=value;
      saveLocal(file,saved);
    },b=>client=localCodex(b,auto),(plan,status,codex)=>{
      if(!managers.has(file))managers.set(file,coordinator(file,serviceChild,activateChat,sidebar));
      // Descent belongs to the single bounded scheduler, not nested pools.
      return managers.get(file)(current,api,{...plan,children:[]},status,codex);
    },gate);
    if(chain.length && result==='idle')sidebar?.linked(binding);
    return {result,watch:client?.watch,idle:client?.idle || (result==='idle' && !client?.watch)};
  }
  const pool=scheduler(root.deviceId,{service,heartbeat,log:result=>console.log('scheduled '+result)});
  let migration,checking,nextAttempt=0;
  async function moveTask(binding,api,move){
    const {stage,child}=store(path.dirname(state)).openMove(move,api,{
      autoOpen:b=>enabled(childStore(state,b.deviceId).file,b),
    });
    await relocate(binding,move,child,stage,payload=>api('moved',payload));
    console.log('relocation verified');
  }
  let delay=2000;
  try{
    while(!pool.stopped && !gate?.paused()){
      try{
        const {api,binding}=local([]);
        if(binding.reviewRequired){await pool.drain();return false;}
        const response=await api('schedule',{revision:pool.revision});
        if(gate?.paused())break;
        if(response.moveCheck && !checking && !migration){
          const store=id=>({read:()=>read(childStore(state,id,sidebar).file)});
          checking=checkMove(binding,response.moveCheck,store,api)
            .then(result=>console.log('move check '+result))
            .catch(()=>console.log('move check unavailable'))
            .finally(()=>{checking=undefined;});
        }
        if(response.move && !migration && Date.now()>=nextAttempt){
          await pool.drain();
          migration=moveTask(binding,api,response.move).catch(async error=>{
            const reason=error instanceof Review?'review':error.writer?'desktop':'retry';
            console.log('relocation waiting',error instanceof Review?error.message:reason);
            try{await api('move-wait',{id:response.move.id,reason});}
            catch{nextAttempt=Date.now()+30000;}
          }).finally(()=>{migration=undefined;});
        }
        const stats=await pool.cycle(response);
        delay=stats?.active || stats?.urgent || stats?.background?1500:3000;
      }catch(e){
        if(e.status===404){await pool.drain();return false;}
        if(e.status===401 || e.status===403 || e instanceof Review)throw e;
        delay=Math.min(delay*2,30000);
        console.log('schedule waiting');
      }
      await sleep(delay);
    }
    return true;
  }finally{await pool.drain();await migration;await checking;}
}

async function main() {
  const [, , mode, arg, config] = process.argv;
  if (process.platform!=='win32') throw Error('usage');
  if(mode==='sidebar' && config && process.argv.length===5){
    console.log(JSON.stringify(configureSidebar(path.resolve(config),arg,readLocal,saveLocal)));
    return;
  }
  if (mode==='auto-open') {
    if (!['on','off','status'].includes(arg) || process.argv.length > 5) throw Error('usage');
    const file = config ?? path.join(process.env.LOCALAPPDATA,'WebObsidian','Codex','device.dpapi');
    const binding = readLocal(file);
    if (arg!=='status') saveLocal(file+'.auto-open',{deviceId:binding.deviceId,enabled:arg==='on'});
    console.log(enabled(file,binding) ? 'auto-open on' : 'auto-open off');
    return;
  }
  const state = arg;
  if(mode==='task-roots' && state){
    const binding=readLocal(state);
    const roots=process.argv.slice(4);
    if(binding.managedBy || binding.reviewRequired || roots.length>16 || !roots.every(allowedName))throw Error('usage');
    saveLocal(state+'.folders',{deviceId:binding.deviceId,roots});
    console.log('Allowed task roots:',roots.length);
    return;
  }
  if(mode==='prepare-chat' && state && config && process.argv.length===5){
    console.log(await prepareSibling(readLocal(state),config));
    return;
  }
  if(mode==='link-chat' && state && config && process.argv.length===7){
    if(existsSync(path.join(path.dirname(state),'supervisor.dpapi')))throw Error('supervised');
    const parent=readLocal(state);
    const target=path.join(path.dirname(state),'chat-'+config+'.dpapi');
    if(!/^[a-f0-9-]{36}$/.test(config) || existsSync(target))throw Error('usage');
    const linked=await linkSibling({...parent,autoOpen:enabled(state,parent)},config,process.argv[5],process.argv[6]);
    writeFileSync(target,protect(JSON.stringify(linked)),{flag:'wx'});
    console.log('paired',path.basename(target));
    return;
  }
  if(mode==='attach-chat' && state && config && process.argv.length===7){
    desktopThreadUrl(config);
    const dir=path.dirname(state);
    if(!existsSync(path.join(dir,'supervisor.dpapi')) || existsSync(path.join(dir,'supervisor.transaction')))throw Error('usage');
    const parent=readLocal(state);
    const pending=path.join(dir,'pending-attach-'+config+'.dpapi');
    const target=childStore(state,config);
    if(target.exists() || existsSync(path.join(dir,'chat-'+config+'.dpapi')))throw Error('already paired');
    await attachExisting({...parent,autoOpen:enabled(state,parent)},config,process.argv[5],process.argv[6],
      deviceApi(parent.origin,parent.token),{
        read:()=>existsSync(pending)?readLocal(pending):undefined,
        create:value=>writeFileSync(pending,protect(JSON.stringify(value)),{flag:'wx'}),
        publish:value=>{target.create(value);unlinkSync(pending);},
      });
    console.log('paired',path.basename(target.file));
    return;
  }
  if (!['pair','once','run'].includes(mode) || !state) throw Error('usage');
  const save = binding => saveLocal(state,binding);
  if (mode==='pair') {
    if (existsSync(state)) throw Error('already paired');
    const local = JSON.parse(readFileSync(config,'utf8').replace(/^\uFEFF/,''));
    const code = readFileSync(0,'utf8').trim();
    mkdirSync(path.dirname(state),{recursive:true});
    const binding = await enroll(local,deviceApi(local.origin),code);
    save(binding);
    console.log('paired');
    return;
  }
  if(existsSync(path.join(path.dirname(state),'supervisor.dpapi')) ||
      existsSync(path.join(path.dirname(state),'supervisor.transaction')))throw Error('supervised');
  const sidebar=mode==='run'?sidebarQueue(path.resolve(state),readLocal):undefined;
  sidebar?.resume();
  if(mode==='run' && await scheduled(state,sidebar)){sidebar.stop();return;}
  const manage=coordinator(state,serviceChild,activateChat,sidebar);
  let delay = 3000;
  do {
    const binding = readLocal(state);
    const autoOpenEnabled = () => enabled(state,binding);
    try {
      const current = {...binding,autoOpen:autoOpenEnabled()};
      const api=deviceApi(binding.origin,binding.token);
      const result = await tick(current,api,save,b=>localCodex(b,autoOpenEnabled),
        mode==='run'?(...args)=>{
          const policy=existsSync(state+'.folders')?readLocal(state+'.folders'):undefined;
          const taskRoots=policy?.deviceId===binding.deviceId?policy.roots:[];
          return manage({...current,taskRoots},api,...args);
        }:undefined);
      if(!result.startsWith('activation-'))console.log(result);
      if (result==='review') {sidebar?.stop();return;}
      delay = result==='idle' ? 20000 : 4000;
    } catch (e) {
      if (e.status===401 || e.status===403 || mode==='once') {sidebar?.stop();throw e;}
      delay = Math.min(delay*2,120000);
      console.log(e.reason ? 'waiting '+e.reason : 'waiting');
    }
    if (mode==='run') await sleep(delay);
  } while (mode==='run');
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  main().catch(e=>{
    if(e.message==='supervised'){
      console.error('Этими привязками управляет supervisor.mjs. Отдельный запуск остановлен.');
      process.exitCode=1;return;
    }
    if(process.argv[2]==='sidebar'){
      console.error('Не удалось изменить или прочитать настройку. Проверьте версию Desktop и привязку агента.');
      process.exitCode=1;
      return;
    }
    if (e.message==='usage' || process.argv[2]==='auto-open') {
      console.error(e.code==='ENOENT' ? 'Привязка агента не найдена' :
        'node packages/codex-agent/agent.mjs auto-open on|off|status [device.dpapi]');
      process.exitCode = 1;
      return;
    }
    const http = ['http',e.status,e.reason].filter(Boolean).join(' ');
    console.error(e instanceof Review ? 'review '+e.message : e.status ? http : 'agent unavailable');
    process.exitCode = 1;
  });
}
