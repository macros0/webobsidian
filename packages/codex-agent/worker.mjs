import { checkLocalPolicy } from '../../scripts/codex-stage0/queue-policy.mjs';
import { win32 } from 'node:path';
import { matchesInput, sapInputs } from './sap-skills.mjs';

// Desktop can start PowerShell without the UNC working directory. Resolve only
// task-relative text documents against the locally verified Windows binding.
export function queueMessage(task, root) {
  const original = '[WebObsidian ' + task.requestId + ']\n' + task.prompt;
  if (task.sourcePaths === undefined) return original;
  if (!Array.isArray(task.sourcePaths) || !task.sourcePaths.length || task.sourcePaths.length>9) return null;
  const paths = [];
  for (const file of task.sourcePaths) {
    if (typeof file !== 'string' || file.length>1024 || !/\.(md|markdown|txt)$/i.test(file) ||
        file.split('/').some(part=>!part || part.startsWith('.') || /[ .]$/.test(part) || /[\\:*?"<>|\x00-\x1f]/.test(part))) return null;
    const absolute = win32.join(root,file);
    if (win32.relative(root,absolute)!==file.replaceAll('/','\\')) return null;
    paths.push(absolute);
  }
  const result = original + '\n\nДля чтения используй полные сетевые пути ниже. Первый путь — статья, остальные — вложения.\n' + paths.join('\n');
  return result.length<=32100 ? result : null;
}
const content = parts => parts.filter(p => p.type === 'text').map(p => p.text).join('\n');

// Desktop can append a second direct exchange to the same turn. Preserve
// the sole native cursor and pair each answer with its numbered question.
// Never infer a web receipt from a group or include tool/delegation data.
function directExchanges(row,task){
  if(row.status!=='completed' || row.items[0]?.type!=='userMessage')return;
  const prompts=[],answers=[];
  for(const item of row.items){
    if(item.kind==='delegation')return;
    if(item.type==='userMessage'){
      if(prompts.length!==answers.length || !item.content.length ||
         item.content.some(p=>p.type!=='text' || typeof p.text!=='string'))return;
      const text=content(item.content);
      if(!text.trim() || text.includes('[WebObsidian ') ||
         (task && (item.clientId===task.clientId || text.includes(task.requestId))))return;
      prompts.push(text);
    }else if(item.type==='agentMessage' && item.phase!=='commentary'){
      if(item.phase!=='final_answer' || answers.length+1!==prompts.length || !item.text?.trim())return;
      answers.push(item.text);
    }
  }
  if(prompts.length!==answers.length || prompts.length<2)return;
  const numbered=items=>items.map((text,i)=>(i+1)+'. '+text).join('\n\n');
  return {turnId:row.id,status:row.status,prompt:numbered(prompts),answer:numbered(answers)};
}

function readTurn(row,task) {
  const users = row.items.filter(i => i.type === 'userMessage');
  if(users.length>1){
    const grouped=directExchanges(row,task);
    if(grouped)return grouped;
  }
  const final = row.items.findLast(i => i.type === 'agentMessage' && i.phase !== 'commentary');
  // Desktop represents a request from another chat as a delegation, without
  // a userMessage. Never send the originating chat ID or its input to the web.
  const first = row.items[0];
  const delegated = !users.length && first?.type === 'functionCallOutput' &&
    first.namespace === 'codex_app' && first.kind === 'delegation' &&
    first.name === 'send_message_to_thread' && typeof first.output === 'string' &&
    /^<codex_delegation>\s*<source_thread_id>[a-f0-9-]{36}<\/source_thread_id>\s*<input>[\s\S]+<\/input>\s*<\/codex_delegation>$/.test(first.output) &&
    !first.output.includes('[WebObsidian ') &&
    row.items.filter(i=>i.kind==='delegation').length===1;
  return {
    turnId:row.id, status:row.status, clientId:users[0]?.clientId,
    input:users.length===1?users[0].content:undefined,
    prompt:users.length === 1 ? content(users[0].content) : delegated ? 'Запрос из другого чата Codex' : '',
    answer:final?.text,
  };
}

// Configuration is reconciled only between turns. Never forward a browser
// object to Codex or enroll a thread implicitly while applying a preference.
export async function syncModel(prefs,current,api,codex){
  if(!prefs || !current?.model)return;
  const {version,requested}=prefs;
  const same=(a,b)=>a.model===b.model && a.effort===b.effort;
  if(!requested && !prefs.refresh && same(current,prefs))return;
  const choices=await codex.modelCatalog();
  if(!choices.length)return;
  const report=(value,error)=>api('model',{version,model:value.model,effort:value.effort,choices,...(error?{error}:{})});
  if(!requested)return report(current);
  await api('model-claim',{version});
  if(Object.keys(requested).length!==2 || !choices.some(c=>c.model===requested.model && c.efforts.includes(requested.effort)))
    return report(current,'unsupported');
  if(same(current,requested))return report(current);
  if(!same(current,prefs))return report(current,'changed');
  let updated;
  try{
    updated=await codex.changeModel({model:requested.model,effort:requested.effort});
  }catch(e){
    if(e.name==='Review')throw e;
    if(e.writer)return report(current,'desktop');
    return report(current,'failed');
  }
  return report(updated,same(updated,requested)?undefined:'changed');
}

// A tick never retries a submission. Only the server's queued -> submitting
// transaction can authorize one add. All later ticks read the native history.
// A resume is a new history boundary, never a request to replay a private
// interval. Inspect the same local binding and return only native IDs.
async function reconnect(binding,api,codex,device,connection){
  const proof={nonce:connection.nonce,threadId:binding.threadId,projectHash:binding.projectHash,previous:device.lastTurn};
  let result;
  try{
    const {turns,observation,queue}=await codex.inspect(device.lastTurn);
    const local=checkLocalPolicy(binding,observation,{
      deviceId:device.id,taskId:device.folder,threadId:device.threadId,state:'unsent',
    });
    if(local.action!=='checkServer')result={reason:local.reason??'verification'};
    else if(turns[0]?.id!==device.lastTurn || !turns.at(-1)?.id)result={reason:'thread'};
    else if(queue.length || turns.at(-1).status!=='completed' ||
      turns.some(t=>!['completed','interrupted','failed'].includes(t.status)))result={reason:'busy'};
    else result={lastTurn:turns.at(-1).id};
  }catch(e){
    const reason=e.name==='Review'?e.message:e.message==='storage'?'storage':'codex';
    result={reason};
  }
  await api('reconnect',{...proof,...result});
  return 'connection-checked';
}

export async function runOnce(binding, api, codex) {
  const { device, task, preferences, connection, activation, catalog } = await api('poll');
  if (device.review) return 'review';
  const review = async reason => {
    await api('review', {reason});
    return 'review';
  };
  if (device.id !== binding.deviceId || device.folder !== binding.taskId ||
      device.threadId !== binding.threadId || device.projectHash !== binding.projectHash) return review('binding');
  if(connection?.state==='checking')return reconnect(binding,api,codex,device,connection);
  const stopped=connection && connection.state!=='connected';
  if(stopped && !activation?.next && !catalog)return 'idle';
  const epoch=connection?.revision?{epoch:connection.revision}:{};
  const lost=async reason=>{
    if(stopped)return 'wait';
    if(!connection || (task && task.state!=='queued'))return review(reason);
    await api('lost',{threadId:binding.threadId,previous:device.lastTurn,epoch:connection.revision,reason});
    return 'connection-lost';
  };

  let state;
  try {
    state = await codex.inspect(device.lastTurn);
  } catch (e) {
    if(e.name==='PendingTurnContext')return 'wait';
    if(e.name==='Review' && ['thread','missing'].includes(e.message))return lost(e.message);
    if (e.name === 'Review') throw e;
    const reason = e.message === 'storage' ? 'storage' : 'codex';
    if (device.waiting !== reason) await api('availability',{reason});
    throw e;
  }
  const { observation, turns, queue } = state;
  const local = checkLocalPolicy(binding, observation, {
    deviceId:device.id, taskId:device.folder, threadId:device.threadId, state:'unsent',
  });
  if (local.action === 'review')return ['thread','missing'].includes(local.reason)?lost(local.reason):review(local.reason);
  if (local.action !== 'checkServer') return 'wait';
  if(stopped)return codex.idle?'idle':'wait';
  const outgoing = task && queueMessage(task,binding.root);
  const skills=sapInputs(task?.sapSkills);
  if (!skills || (task && !outgoing)) return review('binding');
  if (device.waiting && (device.waiting!=='sapUnavailable' || !skills.length)) await api('availability',{reason:null});
  const cursor = turns.findIndex(t => t.id === device.lastTurn);
  if (cursor < 0) return lost('thread');
  const pending = turns.slice(cursor + 1).map(t=>readTurn(t,task));
  const related = t => task && (t.clientId === task.clientId || t.prompt.includes(task.requestId));
  const matches = pending.filter(related);
  const queued = queue.filter(q => task && (q.clientUserMessageId === task.clientId ||
    q.id === task.queueId || content(q.input).includes(task.requestId)));
  if (matches.length > 1 || queued.length > 1 ||
      matches.some(t => t.clientId !== task.clientId || !matchesInput(t.input,outgoing,skills)) ||
      queued.some(q => q.clientUserMessageId !== task.clientId || !matchesInput(q.input,outgoing,skills) ||
        (task.queueId && q.id !== task.queueId)) ||
      (task?.state === 'queued' && (matches.length || queued.length))) return review('ambiguous');
  if (queued.length && matches.length) return 'wait';

  let previous = device.lastTurn;
  for (const t of pending) {
    if (t.status !== 'completed') {
      if(state.memoryTurn===t.turnId && t===pending.at(-1) && !related(t) && (!task || task.state==='queued')){
        // This is a read on behalf of the existing Desktop turn. Never enqueue
        // another message or mark a concurrent web request as submitted.
        await api('desktop-memory',{threadId:binding.threadId,turnId:t.turnId,previous,...epoch});
        return 'desktop-memory';
      }
      if (t.status === 'failed' || (task?.started && Date.now() - task.started > 600_000 && t.status === 'interrupted')) {
        return review('ambiguous');
      }
      break;
    }
    if (!t.prompt || !t.answer || t.answer.length > 128000 || t.prompt.length > 32100) return review('ambiguous');
    const data = {previous, turnId:t.turnId, answer:t.answer,...epoch};
    if (related(t)) {
      await api('sync',{...data, requestId:task.requestId, clientId:task.clientId});
      return 'completed';
    }
    if (t.prompt.startsWith('[WebObsidian ') || t.prompt.length > 32000) return review('ambiguous');
    await api('sync',{...data,prompt:t.prompt});
    previous = t.turnId;
  }
  if (!task) {
    if(codex.idle && preferences && state.currentModel){
      try{await syncModel(preferences,state.currentModel,api,codex);}
      catch(e){
        if(e.name==='Review')throw e;
        if(preferences.requested)return 'model-wait';
      }
      if(preferences.requested)return 'model-checked';
    }
    return 'idle';
  }
  if (task.state === 'queued' && task.needsConfirmation) return 'wait';
  const {requestId,clientId} = task;
  if (task.state !== 'queued') {
    if (!queued.length && !matches.length && Date.now() - task.started > 120_000) return review('ambiguous');
    if (queued.length && task.state === 'submitting') await api('accepted',{requestId,queueId:queued[0].id});
    // notLoaded in our own app-server says nothing about the Desktop process.
    // Only help a single confirmed native submission with no newer turns.
    if (binding.autoOpen === true && task.state === 'accepted' && task.canOpen === true &&
        task.queueId && queued.length === 1 && queue.length === 1 && pending.length === 0 &&
        turns.at(-1).status === 'completed') {
      const {queueId} = task;
      const permit = await api('activate',{requestId,clientId,queueId});
      if (permit.granted === true) {
        try {
          const opened = await codex.openIfWaiting({queueId,clientId,text:outgoing,lastTurn:device.lastTurn,
            ...(skills.length?{skills}:{})});
          if (opened) return 'open-requested';
        } catch {
          return 'open-failed';
        }
      }
    }
    return 'wait';
  }

  // Server rechecks the NAS tree and the binding in the same request.
  if(skills.length && !await codex.hasSkills(skills)){
    if(device.waiting!=='sapUnavailable')await api('availability',{reason:'sapUnavailable'});
    return 'wait';
  }
  const permit = await api('begin',{requestId});
  if (permit.clientId !== clientId) return review('ambiguous');
  const receipt = await codex.add({
    threadId:binding.threadId, clientUserMessageId:clientId,
    input:[{type:'text',text:outgoing,text_elements:[]},...skills],
  });
  if (!receipt.id || receipt.clientUserMessageId !== clientId) return review('ambiguous');
  await api('accepted',{requestId,queueId:receipt.id});
  return 'accepted';
}
