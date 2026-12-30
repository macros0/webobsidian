import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {existsSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
import {protect,desktop} from './windows.mjs';
import {sidebarQueue} from './sidebar.mjs';
import {scheduled} from './agent.mjs';
import {recover,reason} from './recovery.mjs';
import {checkPackage,requireCheck,Hold} from './recovery-policy.mjs';
import {digest,store,baselineFile} from './recovery-store.mjs';

export function releaseGate(pkg,current=desktop,now=Date.now){
  let next=0,stopped=false;
  return {
    stop(){stopped=true;},
    paused(force=false){
      if(!stopped&&(force||now()>=next)){
        try{
          const active=current();
          checkPackage(active);
          stopped=active.desktopVersion!==pkg.desktopVersion||active.exe!==pkg.exe;
          next=now()+30000;
        }catch{stopped=true;}
      }
      return stopped;
    },
  };
}

async function serve(file,gate){
  const sidebar=sidebarQueue(file,f=>JSON.parse(protect(readFileSync(f,'utf8'),true)));
  try{
    sidebar.resume();
    await scheduled(file,sidebar,gate);
  }finally{sidebar.stop();}
}

// A tree may have an HTTP request, a task move or a local check in flight.
// Do not let a new generation touch its state before both schedulers drain.
export async function serveTogether(states,gate,service=serve){
  const jobs=states.map(async state=>{
    try{
      await service(state,gate);
      requireCheck(gate.paused(),'scheduler');
    }finally{gate.stop();}
  });
  const errors=await Promise.allSettled(jobs);
  const failure=errors.find(v=>v.status==='rejected');
  if(failure)throw failure.reason;
}

async function lock(dir){
  const pipe='\\\\.\\pipe\\webobsidian-agent-'+digest(dir.toLowerCase());
  const server=createServer(socket=>socket.destroy());
  await new Promise((resolve,reject)=>{
    server.once('error',()=>reject(new Hold('already-running')));
    server.listen(pipe,resolve);
  });
  return server;
}

// Windows readers can briefly deny replacement of the status file. This
// diagnostic is never used to authorize work or commit a binding transaction.
export function statusReporter(dir,replace=renameSync){
  const file=path.join(dir,'supervisor-status.json');
  let retry;
  return function report(state,details){
    clearTimeout(retry);
    const body=JSON.stringify({time:new Date().toISOString(),pid:process.pid,state,...details})+'\n';
    let attempt=0;
    function publish(){
      const temp=file+'.'+randomUUID();
      let written=false;
      try{
        writeFileSync(temp,body,{flag:'wx'});
        written=true;
        replace(temp,file);
      }catch(error){
        if(written)try{unlinkSync(temp);}catch{}
        if(['EBUSY','EACCES','EPERM'].includes(error.code)&&attempt<6){
          retry=setTimeout(publish,25*2**attempt++).unref();
        }
      }
    }
    publish();
  };
}

export async function supervise(dir,enroll=false,signal,{io,service,current=desktop}={}){
  const storage=store(dir),instance=await lock(dir);
  const report=statusReporter(dir);
  try{
    // Enrollment never starts a second scheduler next to legacy agents.
    // It may only pin the already-approved version; run uses that pin.
    if(enroll){
      requireCheck(!existsSync(path.join(dir,baselineFile)),'enrolled');
      const {summary}=await recover(storage,{enroll:true});
      console.log(JSON.stringify(summary));
      return;
    }
    let retry=5000,attempt=0,previous;
    while(!signal?.aborted){
      let last={};
      const start={attempt:++attempt,previous};
      try{
        storage.rollback();
        report('checking',start);
        const {states,summary,pkg}=await recover(storage,{resume:true,progress:s=>{
          signal?.throwIfAborted();
          last=s;report('checking',{...start,...s});
        }},io);
        if(signal?.aborted)break;
        const gate=releaseGate(pkg,current);
        requireCheck(!gate.paused(),'changed');
        retry=5000;
        report('running',{...start,...summary});
        attempt=0;
        previous=undefined;
        signal?.addEventListener('abort',gate.stop,{once:true});
        try{await serveTogether(states.map(name=>path.join(dir,name)),gate,service);}
        finally{signal?.removeEventListener('abort',gate.stop);}
        if(signal?.aborted)break;
        report('updating');
      }catch(error){
        if(signal?.aborted)break;
        const code=reason(error);
        previous={time:new Date().toISOString(),reason:code,checked:last.checked,
          isolated:last.isolated,accountRetries:last.accountRetries,lastAccountWaitMs:last.lastAccountWaitMs};
        report('waiting',{...start,...last,reason:code});
        await sleep(retry,undefined,{signal}).catch(err=>{if(!signal?.aborted)throw err;});
        retry=Math.min(retry*2,120000);
      }
    }
    report('stopped');
  }finally{instance.close();}
}

async function main(){
  const [mode,input]=process.argv.slice(2);
  const managed=mode==='run'&&process.argv.length===5&&process.argv[4]==='--service';
  requireCheck(process.platform==='win32'&&(process.argv.length===4||managed)&&input,'usage');
  const dir=path.resolve(input);
  if(mode==='status'){
    const state=JSON.parse(readFileSync(path.join(dir,'supervisor-status.json'),'utf8'));
    let alive=false;
    try{process.kill(state.pid,0);alive=true;}catch{}
    console.log(JSON.stringify({...state,alive}));
  }else if(mode==='audit'){
    const result=await recover(store(dir),{audit:true});
    console.log(JSON.stringify(result.summary));
  }else{
    requireCheck(['enroll','run'].includes(mode),'usage');
    const stop=new AbortController();
    if(managed){
      process.stdin.once('end',()=>stop.abort());
      process.stdin.once('error',()=>stop.abort());
      process.stdin.resume();
    }
    try{await supervise(dir,mode==='enroll',managed?stop.signal:undefined);}
    finally{if(managed)process.stdin.destroy();}
  }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  main().catch(e=>{console.error('supervisor',reason(e));process.exitCode=1;});
}
