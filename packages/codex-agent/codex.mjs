import path from 'node:path';
import { homedir } from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { desktop, desktopThreadUrl, deviceApi, inspectWindows, journal, openDesktopThread, Review, validConfig } from './windows.mjs';
import { checkLocalPolicy, matchesUserConfig } from '../../scripts/codex-stage0/queue-policy.mjs';
import { projectChoices, selectProject, checkProject } from './folders.mjs';
import { storedProfile } from './sidebar-db.mjs';
import { matchesInput, skillsAvailable } from './sap-skills.mjs';

export function validateBinding(b) {
  desktopThreadUrl(b.threadId);
  if (!b.taskId || !b.root?.endsWith('\\' + b.taskId.replaceAll('/','\\')) ||
      b.taskId.split('/').some(s=>!s || s.startsWith('.') || /[\\:*?"<>|\x00-\x1f]/.test(s))) throw new Review('binding');
  if (![b.probeTurn,b.threadId].every(v=>/^[0-9a-f-]{36}$/.test(v)) ||
      ![b.projectHash,b.userHash].every(v=>/^[0-9a-f]{64}$/.test(v)) ||
      !b.cliVersion || !b.desktopVersion || b.mode!=='pilot') throw new Review('verification');
}

export async function requireLogin(call, onAccountRetry) {
  const start = Date.now();
  let response;
  try {
    response = await call('account/read',{refreshToken:false});
  } catch (error) {
    // Only the read-only recovery inspection opts in. Never retry a generic
    // RPC, a missing account, an access denial or a request that mutates state.
    if (typeof onAccountRetry !== 'function' || error.rpcMethod !== 'account/read' ||
        error.rpcCode !== -32603) throw error;
    onAccountRetry(Math.max(0,Date.now()-start));
    await sleep(600);
    response = await call('account/read',{refreshToken:false});
  }
  if (!response?.account) throw Object.assign(Error('codex'),{missingAccount:true});
}

export async function readPages(call,method,params) {
  const rows = [];
  let cursor;
  do {
    const page = await call(method,{...params,cursor,limit:50});
    rows.push(...page.data);
    if (rows.length>2000 || (page.nextCursor && page.nextCursor===cursor)) throw new Review('thread');
    cursor = page.nextCursor;
  } while (cursor);
  return rows;
}

// Keep the confirmed cursor itself for runOnce. A missing cursor must still
// cause review. Enrollment and the full local rights audit remain independent.
export async function recentTurns(call,threadId,lastTurn){
  if(!lastTurn)return readPages(call,'thread/turns/list',{threadId,sortDirection:'asc',itemsView:'full'});
  const rows=[],seen=new Set();
  let cursor;
  do{
    const page=await call('thread/turns/list',{threadId,sortDirection:'desc',itemsView:'full',
      limit:cursor?50:5,cursor});
    for(const t of page.data){
      if(rows.length>=2000)throw new Review('thread');
      rows.push(t);
      if(t.id===lastTurn)return rows.reverse();
    }
    cursor=page.nextCursor;
    if(cursor && (seen.has(cursor)||!page.data.length))throw new Review('thread');
    seen.add(cursor);
  }while(cursor);
  throw new Review('thread');
}

// Only the local process can issue RPC. No route accepts an RPC method or executable.
export function startServer(exe,options) {
  const child = spawn(exe,['app-server','--listen','stdio://','-c','windows.sandbox="mxc"','-c','features.prefer_mxc=true'],
    {...options,stdio:['pipe','pipe','ignore']});
  let id = 0, pending, stopped = false;
  const closed=new Promise(resolve=>child.once('close',resolve));
  function fail() {
    stopped = true;
    pending?.reject(Error('codex'));
  }
  child.once('error',fail);
  child.once('exit',fail);
  child.stdin.on('error',fail);
  const write = data => child.stdin.write(JSON.stringify(data)+'\n');
  createInterface({input:child.stdout}).on('line',line=>{
    let msg;
    try { msg = JSON.parse(line); } catch { fail(); return; }
    if (msg.method && msg.id!=null) {
      write({id:msg.id,error:{code:-32601,message:'No additional permissions'}});
    } else if (pending && msg.id===id) {
      if (msg.error) pending.reject(Object.assign(Error('rpc'),{rpcMethod:pending.method,rpcCode:msg.error.code,
        writer:pending.method==='thread/resume' && msg.error.code===-32600 && /already has an active writer/i.test(msg.error.message)}));
      else pending.resolve(msg.result);
    }
  });
  async function call(method,params) {
    if (stopped || pending) throw Error('codex');
    const timer = setTimeout(fail,30000);
    try {
      return await new Promise((resolve,reject)=>{
        pending = {resolve,reject,method};
        write({id:++id,method,params});
      });
    } finally { pending = undefined; clearTimeout(timer); }
  }
  return {
    call,
    async init() {
      await call('initialize',{clientInfo:{name:'webobsidian_agent',version:'0.1.0'},capabilities:{experimentalApi:true}});
      write({method:'initialized',params:{}});
    },
    close() {
      child.stdin.end();
      const timer = setTimeout(()=>{ if (child.exitCode===null) child.kill(); },4000);
      timer.unref();
      return closed;
    },
  };
}

// Never resume and enqueue on the same connection. Closing a temporary
// writer after queue/add would interrupt the first diagnostic.
export async function pinEmptyChat(target,open,read=storedProfile){
  const {root,threadId,desktopProject}=target;
  const file=path.join(homedir(),'.codex','state_5.sqlite');
  const requireMatch=value=>{if(!value)throw new Review('permissions');};
  const checked=()=>{
    try{return read(file,target);}
    catch(e){if(e.code==='SQLITE_BUSY' || e.errcode===5)throw e;throw new Review('permissions');}
  };
  requireMatch(target.phase==='prepared');
  const state=checked();
  if(state==='ready')return;
  requireMatch(state==='initial');
  const writer=open();
  const same=t=>t?.id===threadId && !t.ephemeral && t.cwd.toLowerCase()===root.toLowerCase() &&
    (t.projectId??null)===(desktopProject??null);
  const only=paths=>paths?.length===1 && paths[0].toLowerCase()===root.toLowerCase();
  try{
    await writer.init();
    const {call}=writer;
    await requireLogin(call);
    const {thread}=await call('thread/read',{threadId,includeTurns:false});
    requireMatch(same(thread) && thread.status?.type==='notLoaded');
    for(const method of ['thread/turns/list','thread/queue/list']){
      const page=await call(method,{threadId,limit:1});
      requireMatch(page.data.length===0 && !page.nextCursor);
    }
    const r=await call('thread/resume',{threadId,excludeTurns:true,cwd:root,runtimeWorkspaceRoots:[root],
      approvalPolicy:'never',permissions:'wo_stage0'});
    requireMatch(same(r.thread) && r.approvalPolicy==='never' && r.activePermissionProfile?.id==='wo_stage0' &&
      r.sandbox?.networkAccess===false && only(r.sandbox.writableRoots) && only(r.runtimeWorkspaceRoots));
  }finally{await writer.close();}
  requireMatch(checked()==='ready');
}

export async function stillWaiting(call,threadId,expected) {
  const turns = await call('thread/turns/list',{threadId,sortDirection:'desc',limit:1});
  const last = turns.data[0];
  if (last?.id !== expected.lastTurn || last.status !== 'completed') return false;
  const queue = await call('thread/queue/list',{threadId,limit:2});
  const [entry] = queue.data;
  return !queue.nextCursor && queue.data.length === 1 && entry.id === expected.queueId &&
    entry.clientUserMessageId === expected.clientId && matchesInput(entry.input,expected.text,expected.skills);
}

export function localCodex(binding, autoOpenEnabled = () => binding.autoOpen === true) {
  validateBinding(binding);
  const {root,threadId} = binding;
  let server, openServer, ready = false, idle = false, inspectedModel,watch;
  async function checkConfig(dir) {
    const cfg=await server.call('config/read',{cwd:dir,includeLayers:true});
    const project=cfg.layers.some(l=>l.name.type==='project' && !l.disabledReason &&
      l.name.dotCodexFolder.toLowerCase()===path.join(dir,'.codex').toLowerCase());
    if(!project || !validConfig(cfg.config,dir))throw new Review('configuration');
  }
  async function checkDesktop(target,thread){
    if(target.ungrouped && thread.projectId!=null)throw new Review('thread');
    if(!target.desktopProject)return;
    if(thread.projectId!==target.desktopProject)throw new Review('thread');
    const {project}=await server.call('project/read',{projectId:target.desktopProject});
    checkProject(project,target.projectRoot??target.root,target.desktopProject,target.projectRootsHash,
      target.projectRoot?target.root:undefined);
  }
  async function inspect(lastTurn,onAccountRetry) {
    const files = await inspectWindows(root,false,binding.trustAreas);
    if (files.projectHash!==binding.projectHash || !matchesUserConfig(binding,files)) throw new Review('configuration');
    const {exe,desktopVersion} = desktop();
    const options = {
      cwd:homedir(),windowsHide:true,encoding:'utf8',
      env:Object.fromEntries(Object.entries(process.env).filter(([k])=>! /^(CODEX_|OPENAI_|CHATGPT_|MCP_)/i.test(k))),
    };
    const cliVersion = execFileSync(exe,['--version'],{...options,timeout:10000}).trim().split(' ').at(-1);
    if (cliVersion!==binding.cliVersion || desktopVersion!==binding.desktopVersion) throw new Review('version');
    openServer=()=>startServer(exe,options);
    server = openServer();
    await server.init();
    const {call} = server;
    await requireLogin(call,onAccountRetry);
    await checkConfig(root);
    const {thread} = await call('thread/read',{threadId,includeTurns:false});
    if (thread.id!==threadId || thread.ephemeral || thread.cwd.toLowerCase()!==root.toLowerCase()) throw new Review('thread');
    await checkDesktop(binding,thread);
    const queue = await readPages(call,'thread/queue/list',{threadId});
    const turns = await recentTurns(call,threadId,lastTurn);
    if (!turns.length) throw new Review('thread');
    const {rights,memoryTurn} = await journal(thread,binding,turns.at(-1),value=>{watch=value;},turns.at(-2));
    const observation = {...files,...rights,threadId,root:thread.cwd,cliVersion,desktopVersion,
      codex:'ready',archived:false,effectiveConfigMatches:true};
    ready = true;
    idle = !queue.length && turns.at(-1).status==='completed';
    inspectedModel={model:thread.model,effort:thread.reasoningEffort??null};
    return {observation,queue,turns,currentModel:inspectedModel,memoryTurn};
  }
  return {
    inspect,
    async hasSkills(skills){
      if(!ready)throw new Review('binding');
      const catalog=await server.call('skills/list',{cwds:[root],forceReload:true});
      return skillsAvailable(catalog,root,skills);
    },
    get idle(){return ready && idle;},
    get watch(){return watch;},
    async modelCatalog(){
      if(!ready || !idle)throw new Review('binding');
      const models=await readPages(server.call,'model/list',{includeHidden:false});
      return models.filter(m=>!m.hidden && /^gpt-[a-z0-9][a-z0-9.-]{0,62}$/.test(m.model)).map(m=>({
        model:m.model,efforts:(m.supportedReasoningEfforts??[]).map(e=>e.reasoningEffort)
          .filter(v=>['minimal','low','medium','high','xhigh','max','ultra','persistent'].includes(v)),
      })).filter(m=>m.efforts.length).slice(0,64);
    },
    async changeModel({model,effort}){
      if(!ready || !idle)throw new Review('binding');
      ready=false;
      const read=async()=>{
        const {thread}=await server.call('thread/read',{threadId,includeTurns:false});
        if(thread.id!==threadId || thread.ephemeral || thread.cwd.toLowerCase()!==root.toLowerCase())throw new Review('thread');
        await checkDesktop(binding,thread);
        return {model:thread.model,effort:thread.reasoningEffort??null};
      };
      const before=await read();
      if(before.model!==inspectedModel.model || before.effort!==inspectedModel.effort)return before;
      const same=paths=>paths?.length===1 && paths[0].toLowerCase()===root.toLowerCase();
      const empty=async()=>!(await server.call('thread/queue/list',{threadId,limit:1})).data.length;
      if(!await empty())throw Error('busy');
      const r=await server.call('thread/resume',{threadId,excludeTurns:true,cwd:root,runtimeWorkspaceRoots:[root],
        approvalPolicy:'never',permissions:'wo_stage0',model:before.model});
      if(r.thread?.id!==threadId || r.thread.cwd.toLowerCase()!==root.toLowerCase() ||
          r.activePermissionProfile?.id!=='wo_stage0' || r.approvalPolicy!=='never' ||
          r.sandbox?.networkAccess!==false || !same(r.runtimeWorkspaceRoots) || !same(r.sandbox.writableRoots))
        throw new Review('permissions');
      if(r.thread.status?.type!=='idle' || !await empty())throw Error('busy');
      await checkConfig(root);
      await server.call('thread/settings/update',{threadId,model,effort});
      return read();
    },
    async catalog(parent){
      if(!ready || binding.managedBy)throw new Review('binding');
      return projectChoices(parent,await readPages(server.call,'project/list',{})).map(p=>p.choice);
    },
    async selectProject(parent,setup){
      if(!ready || !idle || binding.managedBy)throw new Review('binding');
      return selectProject(parent,await readPages(server.call,'project/list',{}),setup);
    },
    // The target is derived from the local binding and the PC's allowlist.
    async prepareChat(name,target=binding) {
      if (!ready || !idle || !name?.trim() || name.length>100 || /[\x00-\x1f]/.test(name)) throw new Review('binding');
      ready=false;
      const {root,desktopProject}=target;
      if(root!==binding.root)await checkConfig(root);
      if(desktopProject){
        const {project}=await server.call('project/read',{projectId:desktopProject});
        checkProject(project,target.projectRoot??root,desktopProject,target.projectRootsHash,
          target.projectRoot?root:undefined);
      }
      const created=await server.call('thread/start',{
        cwd:root,ephemeral:false,approvalPolicy:'never',permissions:'wo_stage0',
        runtimeWorkspaceRoots:[root],serviceName:'webobsidian-agent',projectId:desktopProject,
      });
      const {thread,sandbox,activePermissionProfile,approvalPolicy,runtimeWorkspaceRoots}=created;
      const same=value=>typeof value==='string' && value.toLowerCase()===root.toLowerCase();
      if(!thread?.id || !same(thread.cwd) || thread.ephemeral || activePermissionProfile?.id!=='wo_stage0' ||
         approvalPolicy!=='never' || sandbox?.networkAccess!==false ||
         runtimeWorkspaceRoots?.length!==1 || !same(runtimeWorkspaceRoots[0]) ||
         sandbox?.writableRoots?.length!==1 || !same(sandbox.writableRoots[0])) throw new Review('permissions');
      desktopThreadUrl(thread.id);
      await checkDesktop(target,thread);
      await server.call('thread/name/set',{threadId:thread.id,name});
      return thread.id;
    },
    async probeState(id,target=binding) {
      desktopThreadUrl(id);
      if(!ready || id===threadId)throw new Review('binding');
      const {root}=target;
      if(root!==binding.root){
        const files=await inspectWindows(root,false,binding.trustAreas);
        if(files.projectHash!==target.projectHash || !matchesUserConfig(binding,files))throw new Review('configuration');
        await checkConfig(root);
      }
      const {thread}=await server.call('thread/read',{threadId:id,includeTurns:false});
      if(thread.id!==id || thread.ephemeral || thread.cwd.toLowerCase()!==root.toLowerCase())throw new Review('thread');
      await checkDesktop(target,thread);
      const turns=await readPages(server.call,'thread/turns/list',{threadId:id,sortDirection:'asc',itemsView:'full'});
      const queue=await readPages(server.call,'thread/queue/list',{threadId:id});
      if(target.phase==='prepared' && !turns.length && !queue.length){
        if(id!==target.threadId)throw new Review('binding');
        await pinEmptyChat(target,openServer);
      }
      return {turns,queue};
    },
    async queueProbe(id,clientId,text) {
      if(!ready || !idle || id===threadId)throw new Review('binding');
      ready=false;
      const r=await server.call('thread/queue/add',{threadId:id,clientUserMessageId:clientId,
        input:[{type:'text',text,text_elements:[]}]});
      return r.queuedSubmission;
    },
    async openIfWaiting(expected) {
      if (!ready || !autoOpenEnabled()) return false;
      ready = false;
      if (!await stillWaiting(server.call,threadId,expected)) return false;
      openDesktopThread(threadId);
      return true;
    },
    async add(input) {
      if (!ready || input.threadId!==threadId) throw new Review('binding');
      ready = false;
      const r = await server.call('thread/queue/add',input);
      return r.queuedSubmission;
    },
    close() { server?.close(); },
  };
}

export async function enroll(local,api,code) {
  if (local.autoOpen !== undefined && typeof local.autoOpen !== 'boolean') throw new Review('configuration');
  const binding = {...local,autoOpen:local.autoOpen ?? true,toolsVerified:true,reviewRequired:false,deviceId:'enrolling'};
  // Only derive a restart fingerprint locally after the original bytes match.
  delete binding.userPipeInvariantHash;
  delete binding.userAccessHash;
  delete binding.userGroupAccessHash;
  delete binding.userGroupInvariantHash;
  delete binding.trustedGroups;
  const codex = localCodex(binding);
  try {
    const {observation,queue,turns} = await codex.inspect();
    const check = checkLocalPolicy(binding,observation,{...binding,state:'unsent'});
    if (check.action!=='checkServer') throw new Review(check.reason);
    if (queue.length || turns.at(-1).status!=='completed' || !turns.some(t=>t.id===binding.probeTurn)) throw new Review('thread');
    const {deviceId,token} = await api('connect',{
      code,folder:binding.taskId,projectHash:binding.projectHash,threadId:binding.threadId,lastTurn:turns.at(-1).id,
    });
    return {...binding,deviceId,token,userPipeInvariantHash:observation.userPipeInvariantHash,
      userAccessHash:observation.userAccessHash,userGroupAccessHash:observation.userGroupAccessHash,
      trustedGroups:observation.trustedGroups,userGroupInvariantHash:observation.userGroupInvariantHash};
  } finally { codex.close(); }
}

export async function prepareSibling(parent,name) {
  const codex=localCodex(parent);
  try{
    const {observation,queue,turns}=await codex.inspect();
    const check=checkLocalPolicy(parent,observation,{...parent,state:'unsent'});
    if(check.action!=='checkServer' || queue.length || turns.at(-1)?.status!=='completed')throw new Review('verification');
    return await codex.prepareChat(name);
  }finally{codex.close();}
}

export async function linkSibling(parent,chat,threadId,probeTurn,{inspect=inspectWindows,register=enroll}={}) {
  for(const id of [chat,threadId,probeTurn])desktopThreadUrl(id);
  if(parent.reviewRequired || parent.threadId===threadId)throw new Review('binding');
  const current=await inspect(parent.root,false,parent.trustAreas);
  if(!matchesUserConfig(parent,current) || parent.projectHash!==current.projectHash)throw new Review('configuration');
  const {code}=await deviceApi(parent.origin,parent.token)('chat-code',{chat,threadId});
  const {origin,root,taskId,projectHash,cliVersion,desktopVersion,mode,desktopProject,projectRoot,projectRef,projectRootsHash,ungrouped}=parent;
  const verified=await register({origin,root,taskId,projectHash,cliVersion,desktopVersion,mode,desktopProject,projectRoot,projectRef,projectRootsHash,ungrouped,
    autoOpen:parent.autoOpen,trustAreas:parent.trustAreas,userHash:current.userHash,threadId,probeTurn},deviceApi(origin),code);
  if(verified.deviceId!==chat)throw new Review('binding');
  return verified;
}
