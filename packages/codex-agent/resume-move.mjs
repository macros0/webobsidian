import {isDeepStrictEqual} from 'node:util';
import {desktopThreadUrl,inspectWindows} from './windows.mjs';
import {prepare,requireCheck} from './recovery-policy.mjs';
import {digest} from './recovery-store.mjs';
import {profileFor} from './folders.mjs';
import {planMove,relocate} from './relocate.mjs';

// No scheduler, task polling or user input during repair. Both the old and
// the proposed tree must independently meet the normal enrollment policy.
export async function resumeMove({storage,snapshot,pkg,bytes,manager,move,io,guard,progress}){
  const record=snapshot.records.find(r=>r.binding.deviceId===manager);
  const parent={...record.binding,taskRoots:record.folders??[]};
  const api=(method,body)=>io.call(parent,method,body);
  const {stage,child,data,unchanged}=storage.openMove(move,api,{resume:true});
  const {root,old,members}=planMove(parent,move,child);
  const profile=digest(profileFor({root:old,projectHash:move.peers[0].profile},root,Buffer.from(data.backup,'base64')));
  requireCheck(data.profile===profile,'move-journal');
  const batch=new Map(members.map(m=>[m.peer.id,m]));
  const verified=Object.entries(data.verified??{}),started=data.started;
  requireCheck(Array.isArray(started)&&started.length<=members.length&&
    started.every((id,i)=>members[i].peer.id===id)&&
    (started.length===verified.length||started.length===verified.length+1)&&
    new Set(verified.map(([,turn])=>turn)).size===verified.length,'move-journal');
  for(const [i,[id,turn]] of verified.entries()){
    desktopThreadUrl(turn);
    requireCheck(id===started[i]&&turn!==members[i].peer.lastTurn,'move-journal');
  }
  for(const [id,r] of Object.entries(data.releases??{})){
    const peer=batch.get(id)?.peer;
    requireCheck(peer&&peer.threadId===r.threadId&&peer.lastTurn===r.turn,'move-journal');
  }
  const original=[],target=[],desktop=[];
  for(const record of snapshot.records){
    const b=record.binding,m=batch.get(b.deviceId);
    if(!m){
      requireCheck(b.managedBy!==members[0].peer.id && b.folderKey!==move.task &&
        ![root,old].some(r=>r.toLowerCase()===b.root.toLowerCase()),'move');
      original.push(record);target.push(record);desktop.push(b);
      continue;
    }
    requireCheck(isDeepStrictEqual(b,m.b)&&(!m.saved||
      verified.length===members.length&&b.probeTurn===stage.checked(b.deviceId)&&b.projectHash===profile),'move-journal');
    const next={...b,root,taskId:move.to,projectHash:profile,probeTurn:stage.checked(b.deviceId)??b.probeTurn};
    original.push({...record,binding:m.original});target.push({...record,binding:next});
    // Before turn/start an untouched chat still has the old Desktop policy.
    // The NAS profile, in contrast, must already be in the new directory.
    desktop.push(stage.has(b.deviceId)?next:m.original);
  }
  prepare(original,pkg,bytes,snapshot.baseline);
  const {bindings}=prepare(target,pkg,bytes,snapshot.baseline);
  const moved=bindings.find(b=>b.deviceId===members[0].peer.id);
  const other=bindings.find(b=>b.root.toLowerCase()!==root.toLowerCase());
  requireCheck(moved&&other,'isolation');
  await io.missing(old);
  const inspected=await (io.move?.inspect??inspectWindows)(root,false,parent.trustAreas);
  requireCheck(inspected.windows==='clean'&&inspected.projectHash===profile,'configuration');
  io.persisted(bindings,desktop);
  await io.probe(pkg,moved,other);
  await io.probe(pkg,other,moved);
  await guard();
  await io.missing(old);
  io.persisted(bindings,desktop);
  snapshot.unchanged();unchanged();
  progress(verified.length,members.length);
  stage.beforeWrite=async()=>{
    await guard();
    await io.missing(old);
    snapshot.unchanged();unchanged();
  };
  await relocate(parent,move,child,stage,async result=>{
    await guard();
    await io.missing(old);
    unchanged();
    const after=storage.snapshot();
    const expected=target.map(record=>{
      const b=record.binding;
      if(!batch.has(b.deviceId))return record;
      return {...record,binding:{...b,moveId:move.id,probeTurn:stage.checked(b.deviceId)}};
    });
    requireCheck(isDeepStrictEqual(after.baseline,snapshot.baseline)&&isDeepStrictEqual(after.records,expected),'changed');
    io.persisted(expected.map(r=>r.binding));
    after.unchanged();unchanged();
    await api('moved',result);
  },io.move);
}
