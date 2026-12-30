import {randomBytes,randomUUID} from 'node:crypto';
import {enroll} from './codex.mjs';
import {desktopThreadUrl,inspectWindows,openDesktopThread,Review} from './windows.mjs';
import {matchesUserConfig} from '../../scripts/codex-stage0/queue-policy.mjs';
import {prepareFolder,taskPath,chatTitle} from './folders.mjs';

// This is the only message allowed before enrollment. Never interpolate a chat
// name, article, project rule or other server-supplied content into the probe.
export const diagnostic="Служебная проверка инструментов. Только если доступен functions.exec с ALL_TOOLS, выполни в нём одну строку:\ntext([...new Set(ALL_TOOLS.map(t=>t.name.split(\"__\").slice(0,-1).join(\"__\")||t.name))].sort())\nВерни именно результат. Если такого интерфейса нет, без вызова инструментов перечисли доступные сейчас группы, включая отложенные. Не используй другие инструменты, команды, плагины, веб, файлы и другие чаты.";
const exact=items=>items?.length===1 && items[0].type==='text' && items[0].text===diagnostic;
const requireMatch=value=>{if(!value)throw new Review('verification');};
const validTitle=value=>typeof value==='string' && value.trim() && value.length<=100 && !/[\x00-\x1f\x7f]/.test(value);

export function checkChild(parent,child,chat){
  desktopThreadUrl(chat);
  desktopThreadUrl(child.threadId);
  requireMatch(child.managedBy===parent.deviceId && child.deviceId===chat && chat!==parent.deviceId &&
    child.threadId!==parent.threadId && child.origin===parent.origin && child.mode===parent.mode &&
    child.desktopVersion===parent.desktopVersion && child.cliVersion===parent.cliVersion);
  if(child.folderKey){
    desktopThreadUrl(child.folderKey);
    requireMatch(child.root===taskPath(parent,child.taskId) && /^[0-9a-f]{64}$/.test(child.projectHash) &&
      (child.ungrouped===true?!child.desktopProject && !child.projectRoot && !child.projectRef:!!child.desktopProject));
    if(child.projectRoot || child.projectRef)requireMatch(/^[a-f0-9]{64}$/.test(child.projectRef) &&
      child.root.toLowerCase().startsWith(child.projectRoot?.toLowerCase()+'\\'));
  }else requireMatch(child.taskId===parent.taskId && child.root===parent.root &&
    child.projectHash===parent.projectHash && child.desktopProject===parent.desktopProject &&
    child.projectRoot===parent.projectRoot && child.projectRef===parent.projectRef &&
    child.projectRootsHash===parent.projectRootsHash && child.ungrouped===parent.ungrouped);
}

// Explicit local action only. Keep the candidate outside the live scheduler
// until CT102 has accepted the verified sibling. A lost reply can be retried
// using the same protected candidate and credential.
export async function attachExisting(parent,chat,threadId,probeTurn,api,pending,
    {inspect=inspectWindows,register=enroll}={}){
  for(const id of [chat,threadId,probeTurn])desktopThreadUrl(id);
  requireMatch(!parent.reviewRequired && parent.toolsVerified && parent.threadId!==threadId &&
    (!parent.managedBy || parent.folderKey) && chat!==parent.deviceId);
  const files=await inspect(parent.root,false,parent.trustAreas);
  requireMatch(matchesUserConfig(parent,files) && files.projectHash===parent.projectHash);
  const saved=pending.read();
  if(saved){
    checkChild(parent,saved,chat);
    requireMatch(saved.threadId===threadId && saved.probeTurn===probeTurn && saved.phase==='verified' && !saved.reviewRequired);
  }
  const {origin,root,taskId,projectHash,cliVersion,desktopVersion,mode,desktopProject,projectRoot,projectRef,
    projectRootsHash,ungrouped,trustAreas,autoOpen}=parent;
  let boundary;
  const child=await register({origin,root,taskId,projectHash,cliVersion,desktopVersion,mode,desktopProject,projectRoot,
    projectRef,projectRootsHash,ungrouped,trustAreas,autoOpen,userHash:files.userHash,threadId,probeTurn},
    async(method,data)=>{
      requireMatch(method==='connect' && data.threadId===threadId && data.folder===taskId && data.projectHash===projectHash);
      desktopThreadUrl(data.lastTurn);
      boundary=data.lastTurn;
      return {deviceId:chat,token:saved?.token??'woc_'+randomBytes(32).toString('base64url')};
    });
  const verified={...child,managedBy:parent.deviceId,phase:'verified'};
  checkChild(parent,verified,chat);
  requireMatch(verified.toolsVerified && !verified.reviewRequired && boundary && verified.token);
  if(!saved)pending.create(verified);
  const result=await api('attach',{chat,threadId,lastTurn:boundary,projectHash,token:verified.token});
  requireMatch(result?.ok);
  pending.publish(verified);
}

// Run only after a successful idle tick on the parent. Server-side claim is a
// one-shot reservation. The protected local checkpoint is authoritative for
// native IDs, including when a server reply was lost.
export async function activateChat(parent,next,api,codex,store,
    {inspect=inspectWindows,register=enroll,open=openDesktopThread,now=Date.now,install=prepareFolder}={}){
  const {chat,state,name,setup}=next;
  desktopThreadUrl(chat);
  requireMatch(!parent.reviewRequired && parent.toolsVerified && parent.deviceId!==chat);
  const post=(action,body={})=>api('provision',{chat,action,...body});
  try{
    if(!codex.idle)return 'wait';
    const {origin,cliVersion,desktopVersion,mode,autoOpen}=parent;
    if(state==='waiting'){
      requireMatch(!store.exists() && validTitle(name));
      let group;
      if(setup){
        taskPath(parent,setup.folder);
        requireMatch(validTitle(setup.taskName));
        group=setup.desktop?await codex.selectProject(parent,setup):{ungrouped:true};
      }
      // The title can change between poll and claim. Older servers only
      // return {ok:true}, so retain their setup or parent as a fallback.
      const claim=await post('claim');
      const taskName=claim.taskName===undefined?(setup?.taskName??parent.taskName):claim.taskName;
      requireMatch(taskName===undefined || validTitle(taskName));
      const target=setup?await install(parent,setup):
        {root:parent.root,taskId:parent.taskId,projectHash:parent.projectHash,desktopProject:parent.desktopProject,
          projectRoot:parent.projectRoot,projectRef:parent.projectRef,projectRootsHash:parent.projectRootsHash,
          ungrouped:parent.ungrouped,taskName};
      if(setup){
        // Let the next app-server load the new project layer from disk.
        store.create({origin,...target,...group,taskName,chatName:name,cliVersion,desktopVersion,mode,autoOpen,
          managedBy:parent.deviceId,deviceId:chat,clientId:randomUUID(),phase:'installed'});
        return 'installed';
      }
      const threadId=await codex.prepareChat(chatTitle(target,name),target);
      desktopThreadUrl(threadId);
      requireMatch(threadId!==parent.threadId);
      store.create({origin,...target,cliVersion,desktopVersion,mode,autoOpen,
        threadId,managedBy:parent.deviceId,deviceId:chat,clientId:randomUUID(),phase:'prepared'});
      return 'created';
    }
    requireMatch(['creating','checking'].includes(state) && store.exists());
    const local=store.read();
    if(local.phase==='installed'){
      requireMatch(setup && state==='creating' && local.deviceId===chat && local.managedBy===parent.deviceId &&
        local.folderKey===setup.task && local.taskId===setup.folder && local.root===taskPath(parent,setup.folder));
      const files=await inspect(local.root,false,parent.trustAreas);
      requireMatch(matchesUserConfig(parent,files) && files.projectHash===local.projectHash);
      requireMatch(local.taskName===setup.taskName && local.projectRef===setup.desktop);
      if(local.projectRef){
        const group=await codex.selectProject(parent,setup);
        requireMatch(group.desktopProject===local.desktopProject && group.projectRoot===local.projectRoot &&
          group.projectRootsHash===local.projectRootsHash);
      }else requireMatch(local.ungrouped===true);
      const pending={...local,phase:'starting'};
      store.write(pending);
      const threadId=await codex.prepareChat(chatTitle(pending,pending.chatName??'Основной'),pending);
      const created={...pending,threadId,phase:'prepared'};
      checkChild(parent,created,chat);
      store.write(created);
      return 'created';
    }
    checkChild(parent,local,chat);
    const {threadId,clientId,root,projectHash}=local;
    requireMatch(setup?local.folderKey===setup.task && local.taskId===setup.folder && local.projectRef===setup.desktop &&
      (state==='creating'||setup.profile===projectHash):!local.folderKey);
    const finish=async saved=>{
      requireMatch(saved.toolsVerified && !saved.reviewRequired && saved.probeTurn && saved.token);
      await post('finish',{threadId,lastTurn:saved.probeTurn,token:saved.token});
      return 'linked';
    };
    if(local.phase==='verified'){
      requireMatch(state==='checking');
      return await finish(local);
    }
    desktopThreadUrl(clientId);
    const {turns,queue}=await codex.probeState(threadId,local);
    if(local.phase==='prepared'){
      requireMatch(!turns.length && !queue.length);
      if(state==='creating')await post('probe',{threadId,...(setup?{projectHash}:{})});
      // Persist before queue/add. Never send again after an ambiguous failure.
      store.write({...local,phase:'sent',sent:now()});
      const receipt=await codex.queueProbe(threadId,clientId,diagnostic);
      requireMatch(receipt?.clientUserMessageId===clientId && receipt.id);
      return 'probing';
    }
    requireMatch(state==='checking' && local.phase==='sent' && turns.length<=1 && queue.length<=1);
    if(queue.length){
      requireMatch(queue[0].clientUserMessageId===clientId && exact(queue[0].input));
      if(!turns.length && !local.opened && autoOpen){
        store.write({...local,opened:true});
        open(threadId);
      }
      return 'wait';
    }
    if(!turns.length){
      requireMatch(now()-local.sent<120000);
      return 'wait';
    }
    const [turn]=turns;
    // Another app-server can observe an incomplete Desktop turn (including
    // "interrupted") while its journal is being written. Never enroll from
    // that snapshot, and never requeue. Time from observation, not submission:
    // the PC might have been off for hours between the two.
    if(turn.status!=='completed'){
      if(turn.status==='failed')throw new Review('verification');
      if(local.observed===undefined)store.write({...local,observed:now()});
      else requireMatch(now()-local.observed<120000);
      return 'wait';
    }
    const users=turn.items.filter(i=>i.type==='userMessage');
    requireMatch(users.length===1 && users[0].clientId===clientId && exact(users[0].content));
    const files=await inspect(root,false,parent.trustAreas);
    requireMatch(matchesUserConfig(parent,files) && files.projectHash===projectHash);
    const {phase,opened,sent,observed,clientId:unused,...binding}=local;
    // enroll rereads the actual journal and checks the inventory and rights.
    // Save a fresh credential locally before allowing CT102 to publish the link.
    const child=await register({...binding,trustAreas:parent.trustAreas,userHash:files.userHash,probeTurn:turn.id},async (method,data)=>{
      requireMatch(method==='connect' && data.threadId===threadId && data.lastTurn===turn.id);
      return {deviceId:chat,token:'woc_'+randomBytes(32).toString('base64url')};
    });
    checkChild(parent,child,chat);
    const saved={...child,phase:'verified'};
    store.write(saved);
    return await finish(saved);
  }catch(error){
    if(!(error instanceof Review) && !['outside_roots','existing_profile','rules_conflict','configuration','filesystem'].includes(error.reason))throw error;
    await post('review');
    return 'review';
  }
}
