import {desktopThreadUrl,journalStamp} from './windows.mjs';

// The scheduler never submits anything. Its inputs are opaque device IDs,
// lstat hints from previously verified journals, and periodic audit deadlines.
// Every dispatch (also after recovery) goes through the normal agent tick.
export function scheduler(root,{service,heartbeat,stamp=journalStamp,now=Date.now,log=()=>{}}){
  const entries=new Map(),running=new Map();
  let revision,links,sequence=0,stopped=false;

  function layout(response){
    if(!/^[a-f0-9]{64}$/.test(response.revision))throw Error('schedule');
    if(response.links){
      const tree=new Map([[root,null]]);
      for(const [id,parent] of response.links){
        desktopThreadUrl(id);desktopThreadUrl(parent);
        if(tree.has(id) || id===parent)throw Error('schedule');
        tree.set(id,parent);
      }
      for(const [id,parent] of tree){
        if(id===root)continue;
        if(parent!==root && tree.get(parent)!==root)throw Error('schedule');
      }
      for(const [id,e] of entries)if(tree.get(id)!==e.parent)entries.delete(id);
      for(const [id,parent] of tree)if(!entries.has(id)){
        entries.set(id,{id,parent,due:0,beat:Infinity,audit:0,served:0});
      }
      revision=response.revision;
      links=tree;
    }
    if(!links || revision!==response.revision || !Array.isArray(response.ready))throw Error('schedule');
    const ready=new Set(response.ready);
    for(const id of ready)if(!links.has(id))throw Error('schedule');
    return ready;
  }

  function start(e,light){
    const chain=e.parent && e.parent!==root?[e.parent,e.id]:e.parent?[e.id]:[];
    const job=async()=>{
      try{
        if(light){
          if(await heartbeat(chain))e.wake=true;
        }else{
          e.served=++sequence;
          const {result,watch,idle}=await service(chain);
          e.wake=false;
          e.watch=watch;
          e.hot=!!(result!=='review' && (!idle || !['idle','completed'].includes(result)));
          if(result==='review'){
            e.due=now()+120000;
            if(e.id===root)stopped=true;
          }else{
            e.due=now()+(e.hot?1000:0);
            e.audit=now()+(e.id===root?60000:900000);
          }
          if(result!=='idle')log(result);
        }
        // Spread per-token liveness checks. A parent cannot vouch for a child.
        e.beat=now()+55000+(e.served%20)*1000;
        e.failures=0;
      }catch(error){
        e.wake=true;
        e.failures=Math.min((e.failures||0)+1,5);
        e.due=now()+Math.min(60000,2000*2**e.failures);
        log('waiting');
      }
    };
    const pending=job().finally(()=>running.delete(e.id));
    running.set(e.id,{pending,light});
  }

  async function cycle(response){
    if(stopped)return;
    const ready=layout(response);
    const time=now(),hot=[],cold=[],beats=[];
    const candidates=[...entries.values()].filter(e=>time>=e.due && !running.has(e.id));
    // Bound the Windows filesystem work even with thousands of registered tasks.
    for(let i=0;i<candidates.length;i+=48){
      await Promise.all(candidates.slice(i,i+48).map(async e=>{
        if(e.wake || e.hot || ready.has(e.id))return hot.push(e);
        if(e.watch){
          try{if(await stamp(e.watch.file)!==e.watch.stamp)return hot.push(e);}
          catch{return hot.push(e);}
        }
        if(time>=e.audit)return cold.push(e);
        if(time>=e.beat)beats.push(e);
      }));
    }
    const fair=(a,b)=>a.served-b.served;
    hot.sort(fair);cold.sort(fair);beats.sort((a,b)=>a.beat-b.beat);
    const inFlight=[...running.values()].filter(v=>!v.light).length;
    const slots=Math.max(0,3-inFlight);
    // Rotate active lookups. Keep background progress during sustained activity.
    const urgent=hot.length,background=cold.length;
    for(let i=0;i<slots && (hot.length || cold.length);i++){
      const periodic=cold.length && sequence%8===7;
      start(periodic || !hot.length ? cold.shift() : hot.shift(),false);
    }
    for(const e of beats.slice(0,Math.max(0,32-running.size)))start(e,true);
    return {tracked:entries.size,active:running.size,urgent,background};
  }

  return {cycle,get revision(){return revision;},get stopped(){return stopped;},
    drain:()=>Promise.all([...running.values()].map(v=>v.pending))};
}
