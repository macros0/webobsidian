import path from 'node:path';
import {homedir} from 'node:os';
import {readFileSync,lstatSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {desktop,deviceApi,validConfig,journalStamp,Review} from './windows.mjs';
import {localCodex,startServer} from './codex.mjs';
import {checkWorkspaces,storedProfile,Refused,moveCompatibility} from './sidebar-db.mjs';
import {checkPackage,checkTopology,checkDevice,checkChat,checkProbe,screen,
  requireCheck,isolationCommand,Hold} from './recovery-policy.mjs';
import {digest,moveKey} from './recovery-store.mjs';

const home=path.join(homedir(),'.codex');
const options=cwd=>({cwd,windowsHide:true,encoding:'utf8',
  env:Object.fromEntries(Object.entries(process.env).filter(([k])=>! /^(CODEX_|OPENAI_|CHATGPT_|MCP_)/i.test(k)))});

export function installed(){
  const pkg=desktop();
  checkPackage(pkg);
  const out=execFileSync(pkg.exe,['--version'],{...options(homedir()),timeout:10000});
  const cliVersion=out.trim().split(' ').at(-1);
  requireCheck(/^\d+\.\d+\.\d+[\w.-]*$/.test(cliVersion),'cli');
  return {...pkg,cliVersion};
}

async function probe(pkg,b,other){
  const server=startServer(pkg.exe,options(b.root));
  try{
    await server.init();
    const cfg=await server.call('config/read',{cwd:b.root,includeLayers:true});
    requireCheck(validConfig(cfg.config,b.root) && cfg.layers.some(l=>l.name.type==='project' &&
      !l.disabledReason && l.name.dotCodexFolder.toLowerCase()===path.join(b.root,'.codex').toLowerCase()),'configuration');
    checkProbe(await server.call('command/exec',isolationCommand(b,other)));
  }finally{await server.close();}
}

function persisted(bindings,desktop=bindings){
  checkWorkspaces(path.join(home,'.codex-global-state.sqlite'),desktop);
  for(const b of desktop)requireCheck(storedProfile(path.join(home,'state_5.sqlite'),b)==='ready','permissions');
  for(const b of bindings){
    requireCheck(digest(readFileSync(path.join(b.root,'.codex','config.toml')))===b.projectHash,'configuration');
  }
}

async function inspect(b,device,onAccountRetry){
  const client=localCodex(b);
  try{
    const state=await client.inspect(device.lastTurn,onAccountRetry);
    checkChat(b,device,state);
    return client.watch;
  }finally{client.close();}
}

const live={
  compatibility:moveCompatibility,
  installed,config:()=>readFileSync(path.join(home,'config.toml')),persisted,probe,inspect,
  call:(b,method,body)=>deviceApi(b.origin,b.token)(method,body),
  missing:root=>requireCheck(!lstatSync(root,{throwIfNoEntry:false}),'move'),
  stamp:journalStamp,
};

// Two readers at most. Wait for in-flight readers to finish on every failure.
async function pairs(items,fn){
  for(let i=0;i<items.length;i+=2){
    const results=await Promise.allSettled(items.slice(i,i+2).map(fn));
    const failed=results.find(r=>r.status==='rejected');
    if(failed)throw failed.reason;
  }
}

// Audit and enrollment never resume moves. Service startup may finish one
// locally journaled move, then must pass a fresh, read-only preflight.
export async function recover(storage,{audit=false,enroll=false,resume=false,progress=()=>{}}={},io=live){
  requireCheck(!storage.hasPending(),'transaction');
  const snapshot=storage.snapshot();
  requireCheck(snapshot.baseline || enroll || audit,'baseline');
  const pkg=io.installed(),bytes=io.config();
  const screened=screen(snapshot.records,pkg,bytes,snapshot.baseline);
  const bindings=snapshot.records.map(r=>r.binding),update=screened.update;
  const distinct=items=>[...new Map(items.map(b=>[b.root.toLowerCase(),b])).values()];
  const managers=bindings.filter(b=>!b.managedBy);
  const summary={desktopVersion:pkg.desktopVersion,cliVersion:pkg.cliVersion,managers:managers.length,
    moves:io.compatibility(pkg.desktopVersion),
    bindings:bindings.length,folders:distinct(bindings).length,update,checked:0,isolated:0,accountRetries:0};
  const topology=async(allow=false)=>{
    const responses=[];
    let pending;
    for(const b of managers){
      const {move,...rest}=await io.call(b,'schedule');
      if(move){
        requireCheck(allow&&!pending,'move');
        pending={manager:b.deviceId,move};
      }
      responses.push([b.deviceId,rest]);
    }
    checkTopology(bindings,responses);
    return pending;
  };
  const checkEnvironment=()=>{
    const current=io.installed();
    requireCheck(current.desktopVersion===pkg.desktopVersion && current.cliVersion===pkg.cliVersion &&
      current.exe===pkg.exe && io.config().equals(bytes),'changed');
  };
  const watches=[];
  progress({...summary});
  const pending=await topology(resume&&!audit&&!enroll&&!update&&summary.moves.status==='ready');
  if(pending){
    const {resumeMove}=await import('./resume-move.mjs');
    const key=moveKey(pending.move);
    const guard=async()=>{
      const next=await topology(true);
      requireCheck(next?.manager===pending.manager&&moveKey(next.move)===key,'move');
      checkEnvironment();
    };
    await resumeMove({storage,snapshot,pkg,bytes,io,...pending,guard,
      progress:(checked,total)=>progress({...summary,move:{checked,total}})});
    return recover(storage,{progress},io);
  }
  const plan=screened.finish();
  const approved=plan.bindings,roots=distinct(approved);
  io.persisted(approved);
  // Probe before polling. A denied recovery must not continuously refresh
  // device presence on the server when a filesystem boundary has failed.
  await pairs(roots,async b=>{
    await io.probe(pkg,b,roots[(roots.indexOf(b)+1)%roots.length]);
    summary.isolated++;
    progress({...summary});
  });
  await pairs(approved,async b=>{
    const {device}=await io.call(b,'poll');
    checkDevice(b,device);
    const watch=await io.inspect(b,device,elapsed=>{
      summary.accountRetries++;
      summary.lastAccountWaitMs=elapsed;
      progress({...summary});
    });
    requireCheck(watch?.file&&watch.stamp,'journal');
    watches.push(watch);
    summary.checked++;
    progress({...summary});
  });
  async function recheck(){
    await topology();
    checkEnvironment();
    io.persisted(approved);
    for(const w of watches)requireCheck(await io.stamp(w.file)===w.stamp,'busy');
    snapshot.unchanged();
  }
  if(audit)await recheck();
  else summary.backup=await storage.commit(snapshot,plan,recheck);
  const states=snapshot.records.filter(r=>!r.binding.managedBy).map(r=>r.name);
  return {states,summary,pkg};
}

// Messages from RPC, the network and Windows can contain paths and secrets.
export function reason(error){
  if((error instanceof Hold||error instanceof Review||error instanceof Refused)&&
    /^[a-z-]{1,32}$/.test(error.message))return error.message;
  if(error.status===401||error.status===403)return 'authorization';
  if(error.missingAccount===true)return 'signed-out';
  if(error.rpcMethod==='account/read')return error.rpcCode===-32603?'account-internal':'account-read';
  if(error.code==='ENOENT'||error.message==='storage')return 'storage';
  if(error.message==='http'||error.message==='fetch failed')return 'server';
  return 'unavailable';
}
