import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {scheduler} from './scheduler.mjs';
import {recentTurns} from './codex.mjs';
import {cachedReader} from './agent.mjs';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

function fixture(size){
  const ids=Array.from({length:size},()=>randomUUID());
  let time=1,work=[],beats=[],first=true;
  const parent=i=>i%5===1 || i===0 ? ids[0] : ids[i-((i-1)%5)];
  const links=ids.slice(1).map((id,i)=>[id,parent(i+1)]);
  const live=new Set(),changed=new Set();
  const pool=scheduler(ids[0],{
    now:()=>time,stamp:async file=>changed.has(file)?'new':'original',
    service:async chain=>{
      const id=chain.at(-1)??ids[0];
      work.push(id);
      assert.equal(chain.length, id===ids[0]?0:parent(ids.indexOf(id))===ids[0]?1:2);
      if(chain.length===2)assert.equal(chain[0],parent(ids.indexOf(id)));
      const busy=live.has(id);
      return {idle:!busy,result:busy?'wait':'idle',watch:{file:id,stamp:changed.has(id)?'new':'original'}};
    },
    heartbeat:async chain=>{beats.push(chain.at(-1)??ids[0]);return false;},
  });
  const step=async(ready=[],ms=1500)=>{
    time+=ms;work=[];beats=[];
    const stats=await pool.cycle({revision:'c'.repeat(64),links:first?links:undefined,ready});
    first=false;
    await pool.drain();
    assert(work.length<=3);
    return {work,beats,stats};
  };
  return {ids,step,live,changed,pool};
}

for(const size of [12,100,500]){
  test('active web search, nested chat and Desktop updates take priority over '+size+' chats',async()=>{
    const {ids,step,live,changed}=fixture(size);
    const target=ids.at(-1),other=ids.at(-2);
    await step();
    assert.deepEqual((await step([target])).work[0],target);
    live.add(target);
    for(let i=0;i<5;i++)assert((await step([target])).work.includes(target));
    live.delete(target);
    await step();
    // Settle all journal watches. A heartbeat is not a full Codex inspection.
    for(let i=0;i<Math.ceil(size/3)+3;i++)await step();
    assert.equal((await step()).work.length,0);
    changed.add(other);
    const wake=await step([target]);
    assert(wake.work.includes(other) && wake.work.includes(target));
    assert.equal((await step()).work.length,0);
    const checks=new Set();
    for(let n=0;n<40;n++){
      const tick=await step([],3000);
      for(const id of tick.beats.concat(tick.work))checks.add(id);
      assert(tick.work.every(id=>id===ids[0]));
    }
    assert.equal(checks.size,size);
    console.log('idle/single web/local wake, per-device checks over 120s',size,0,1,1,checks.size);
  });
}

test('no duplicate work for a stalled chat, no stale branch after revocation',async()=>{
  const [root,a,b,c,d]=Array.from({length:5},()=>randomUUID());
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  let calls=[];
  const pool=scheduler(root,{heartbeat:async()=>false,service:async chain=>{
    calls.push(chain.at(-1)??root);if(chain.at(-1)===a)await gate;
    return {idle:true,result:'idle'};
  }});
  const first={ready:[a],revision:'a'.repeat(64),links:[a,b,c,d].map(id=>[id,root])};
  await pool.cycle(first);
  await pool.cycle({...first,ready:[d,a],links:undefined});
  assert.equal(calls.filter(id=>id===a).length,1);
  assert(calls.includes(d));
  release();await pool.drain();
  await pool.cycle({revision:'b'.repeat(64),links:[],ready:[]});
  await assert.rejects(pool.cycle({revision:pool.revision,ready:[a]}),/schedule/);
  await assert.rejects(pool.cycle({revision:pool.revision,links:[[a,d]],ready:[]}),/schedule/);
  await assert.rejects(pool.cycle({revision:pool.revision,links:[['../x',root]],ready:[]}));
});

test('busy chats rotate and allow cold chats to run under sustained load',async()=>{
  const {step,ids}=fixture(50);
  const served=new Set();
  for(let n=0;n<150;n++)for(const id of (await step(ids.slice(0,10))).work)served.add(id);
  assert.equal(served.size,50);
});

test('encrypted state cache returns independent data, invalidates on change and fails closed',()=>{
  const dir=mkdtempSync(join(tmpdir(),'wo-cache-')),file=join(dir,'key');
  try{
    let count=0;
    const read=cachedReader(bytes=>{count++;return JSON.parse(bytes)});
    writeFileSync(file,'{"id":"one"}');
    read(file).id='modified';assert.equal(read(file).id,'one');assert.equal(count,1);
    writeFileSync(file,'{"id":"two"}');assert.equal(read(file).id,'two');
    writeFileSync(file,'invalid');assert.throws(()=>read(file));
    rmSync(file);assert.throws(()=>read(file));
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('history stops at confirmed turn, keeps the full unsynchronized tail and rejects missing or cycling cursors',async()=>{
  const pages={start:{data:[{id:'4'},{id:'3'}],nextCursor:'page2'},
    page2:{data:[{id:'2'},{id:'1'}],nextCursor:'page3'},page3:{data:[{id:'0'}]}};
  let calls=0;
  const call=async(method,p)=>{
    assert.equal(method,'thread/turns/list');assert.equal(p.sortDirection,'desc');
    calls++;return pages[p.cursor??'start'];
  };
  assert.deepEqual(await recentTurns(call,'t','4'),[{id:'4'}]);assert.equal(calls,1);
  assert.deepEqual((await recentTurns(call,'t','2')).map(t=>t.id),['2','3','4']);assert.equal(calls,3);
  await assert.rejects(recentTurns(call,'t','missing'),/thread/);
  pages.page2.nextCursor='page2';
  await assert.rejects(recentTurns(call,'t','missing'),/thread/);
});
