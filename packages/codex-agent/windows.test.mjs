import { test } from 'node:test';
import {queueMessage} from './worker.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { validConfig, readRights, inspectJournal, protect, deviceApi } from './windows.mjs';

const root = '\\\\nas\\vault\\Тест';
const cfg = {
  approval_policy:'never', default_permissions:'wo_stage0', windows:{sandbox:'mxc'},web_search:'disabled',
  features:{artifact:false,apps:false,browser_use:false,computer_use:false,in_app_browser:false,memories:false,prefer_mxc:true},
  apps:{_default:{enabled:false}},
  mcp_servers:{node_repl:{enabled:false},artifact_session:{enabled:false}},
  permissions:{wo_stage0:{filesystem:{':minimal':'read',[root]:'write'},network:{enabled:false}}},
  plugins:Object.fromEntries(['unified-computer-use','chrome','computer-use','browser','codex-app-tools']
    .map(x=>x+'@openai-bundled').concat('codex-security@openai-curated-remote').map(x=>[x,{enabled:false}])),
};
const snapshot = {
  cwd:root,active_permission_profile:{id:'wo_stage0'},approval_policy:'never',
  permission_profile:{type:'managed',network:'restricted',file_system:{type:'restricted',entries:[
    {access:'read',path:{type:'special',value:{kind:'minimal'}}},
    {access:'write',path:{type:'path',path:root}},
  ]}},
};
test('unexpected MCP or filesystem access stops enrollment', () => {
  assert.equal(validConfig(cfg,root),true);
  assert.equal(validConfig({...cfg,mcp_servers:{...cfg.mcp_servers,other:{}}},root),false);
  assert.equal(validConfig({...cfg,web_search:'live'},root),false);
  const expanded = structuredClone(cfg);
  expanded.permissions.wo_stage0.filesystem['C:\\'] = 'read';
  assert.equal(validConfig(expanded,root),false);
});
test('Desktop restart changes only the UUID of the disabled node_repl pipe', async () => {
  const { userConfigHashes } = await import('./windows.mjs');
  const prefix = "[mcp_servers.node_repl.env]\r\nOTHER = 'keep'\r\n";
  const pipe = "SKY_CUA_NATIVE_PIPE_DIRECTORY = '\\\\.\\pipe\\codex-computer-use-";
  const first = '00000000-0000-4000-8000-000000000001';
  const next = '00000000-0000-4000-8000-000000000002';
  const data = prefix + pipe + first + "'\r\n[features]\r\nmemories = false\r\n";
  const hashes = text => userConfigHashes(Buffer.from(text));
  const saved = hashes(data);
  assert.match(saved.userPipeInvariantHash,/^[0-9a-f]{64}$/);
  const current = hashes(data.replace(first,next));
  assert.notEqual(current.userHash,saved.userHash);
  assert.equal(current.userPipeInvariantHash,saved.userPipeInvariantHash);
  for (const other of [data.replace('false','true'),data.replace('keep','changed'),data.replace('node_repl','other'),
    data.replace(first,'invalid'),data.replace('computer-use','other'),data + data,data.replace(first,next + '/other')]) {
    assert.notEqual(hashes(other).userPipeInvariantHash,saved.userPipeInvariantHash);
  }
  assert.equal(validConfig({...cfg,mcp_servers:{...cfg.mcp_servers,node_repl:{enabled:true}}},root),false);
});
test('separates the top-level Desktop model and reasoning effort from the safety settings',async()=>{
  const {userConfigHashes,projectTrustHashes}=await import('./windows.mjs');
  const {matchesUserConfig}=await import('../../scripts/codex-stage0/queue-policy.mjs');
  const area='\\\\NAS\\vault\\Работа',trustAreas=[area];
  const trusted=folder=>"[projects.'"+folder+"']\ntrust_level = \"trusted\"\n\n";
  const config='model = "gpt-6.3-astra"\nmodel_reasoning_effort = "xhigh"\nmodel_provider = "openai"\n'+
    "[mcp_servers.node_repl.env]\nSKY_CUA_NATIVE_PIPE_DIRECTORY = '\\\\.\\pipe\\codex-computer-use-00000000-0000-4000-8000-000000000001'\n\n"+
    '[features]\nmemories = false\n\n'+trusted(area);
  const observed=s=>({trustAreas,...userConfigHashes(Buffer.from(s)),...projectTrustHashes(Buffer.from(s),trustAreas)});
  const saved=observed(config);
  const switched=config.replace('gpt-6.3-astra','gpt-6.2-sol');
  const shifted=switched.replace('xhigh','medium').replace('00000000-0000-','11111111-0000-');
  assert.ok(shifted.includes('codex-computer-use-11111111-0000-'));
  assert.equal(matchesUserConfig(saved,observed(switched)),true);
  assert.equal(matchesUserConfig(saved,observed(shifted)),true);
  assert.equal(matchesUserConfig(saved,observed(shifted+trusted(area+'\\Проект'))),true);
  assert.equal(matchesUserConfig({userHash:saved.userHash},observed(switched)),false);
  for(const sample of [shifted.replace('openai','other'),shifted.replace('false','true'),
    shifted.replace('medium','custom'),shifted.replace('gpt-6.2-sol','other/vendor'),
    shifted.replace('model =','[other]\nmodel ='),shifted.replace('model =','model = "gpt-6-sol"\nmodel ='),
    shifted.replace('trusted','untrusted'),shifted.replace(trusted(area),''),shifted+trusted(area+'2'),
    shifted+'[mcp_servers.test]\nenabled = true\n',shifted.replace('model_provider','network'),
    shifted.replace('model =','value = """\nmodel =').replace('model_provider','"""\nmodel_provider')]){
    assert.equal(matchesUserConfig(saved,observed(sample)),false);
  }
  for(const prefix of ['[projects.demo]\n','[profiles.remote]\n','[mcp_servers.example.env]\n']){
    assert.equal(matchesUserConfig(observed(prefix+config),observed(prefix+switched)),false);
  }
});
test('only exact added Desktop trust records under approved NAS project folders may vary',async()=>{
  const {userConfigHashes,projectTrustHashes}=await import('./windows.mjs');
  const {matchesUserConfig}=await import('../../scripts/codex-stage0/queue-policy.mjs');
  const area='\\\\NAS\\vault\\Работа\\Задачи';
  const trustAreas=[area];
  const entry=p=>"[projects.'"+p+"']\ntrust_level = \"trusted\"\n\n";
  const data="[features]\nmemories = false\n\n";
  const first=entry(area),second=entry(area+'\\Зарплата');
  const fingerprint=s=>({trustAreas,...userConfigHashes(Buffer.from(s)),...projectTrustHashes(Buffer.from(s),trustAreas)});
  const current=fingerprint(data+first);
  assert.equal(matchesUserConfig(current,fingerprint(data+first+second)),true);
  for(const sample of [data,data+second,data+first+entry(area+'2'),data+first+entry(area+'\\..\\Secret'),
    data+first+second.replace('trusted','untrusted'),data.replace('false','true')+first+second,
    data+first+second+'other = true\n',data+first+second+'[features]\napps = true\n']){
    assert.equal(matchesUserConfig(current,fingerprint(sample)),false);
  }
});
test('per-chat choices need a current snapshot, idle ownership, and an exact model and effort',async()=>{
  const {syncModel}=await import('./worker.mjs');
  const current={model:'gpt-6.3-astra',effort:null};
  const requested={model:'gpt-6.2-sol',effort:'high'};
  const choices=[{model:'gpt-6.2-sol',efforts:['high']}];
  const base={...current,version:4,requested};
  let saved=current;
  const adapter={modelCatalog:async()=>choices,changeModel:async pick=>{saved=pick;return saved;}};
  const api=async(method,body)=>{if(method==='model')return body;};
  const run=async(prefs,device=adapter)=>syncModel(prefs,current,api,device);
  assert.deepEqual(await run({version:0}),{...current,version:0,choices});
  assert.equal(await run({...current,version:2}),undefined);
  assert.equal((await run({...base,model:'other'})).error,'changed');
  assert.equal((await run({...base,requested:{...requested,effort:'low'}})).error,'unsupported');
  assert.equal((await run({...base,requested:{...requested,cwd:'other'}})).error,'unsupported');
  assert.equal((await run(base,{...adapter,changeModel:async()=>{throw Object.assign(Error(),{writer:true})}})).error,'desktop');
  assert.deepEqual(saved,current);
  await assert.rejects(syncModel(base,current,async()=>{throw Error('expired')},adapter),/expired/);
  assert.deepEqual(saved,current);
  assert.deepEqual(await run(base),{...requested,version:4,choices});
  assert.deepEqual(saved,requested);
});

test('journal reader rejects extra read roots and absent inventory', () => {
  const expanded = structuredClone(snapshot);
  expanded.permission_profile.file_system.entries.push({access:'read',path:{type:'path',path:'C:\\'}});
  assert.equal(readRights(snapshot).restrictedReads,true);
  assert.equal(readRights(expanded).restrictedReads,false);
  assert.throws(()=>inspectJournal([], {probeTurn:'missing'}, 'last'));
});

test('a fresh Desktop start with delayed context waits without accepting the previous rights',async()=>{
  const {inspectLiveJournal}=await import('./windows.mjs');
  const b={root,threadId:'thread',probeTurn:'previous'};
  const now=Date.now();
  const event=(type,fields)=>({type:'event_msg',timestamp:new Date(now).toISOString(),payload:{type,...fields}});
  const item=payload=>({type:'response_item',payload});
  const context=turn_id=>({type:'turn_context',payload:{...snapshot,turn_id}});
  const inventory=['apply_patch','clock','exec_command','goals','image_gen','list_mcp_resource_templates',
    'list_mcp_resources','message_user','read_mcp_resource','view_image','write_stdin'];
  const rows=[context('previous'),
    item({type:'custom_tool_call',name:'exec',call_id:'a',input:'ALL_TOOLS'}),
    item({type:'custom_tool_call_output',call_id:'a',output:[{text:JSON.stringify(inventory)}]}),
    event('task_complete',{turn_id:'previous'}),
    event('thread_settings_applied',{thread_id:'thread',thread_settings:snapshot}),
    event('task_started',{turn_id:'current'})];
  const current={id:'current',status:'inProgress',startedAt:Math.floor(now/1000)};
  const previous={id:'previous',status:'completed'};
  const check=(r=rows,t=current,p=previous,elapsed=14000)=>inspectLiveJournal(r,b,t,p,now+elapsed);
  const held={name:'Review',message:'thread'};
  assert.throws(()=>inspectJournal(rows,b,current.id),held);
  assert.throws(()=>check(),{name:'PendingTurnContext'});
  assert.throws(()=>check(rows,{...current,status:'interrupted'}),{name:'PendingTurnContext'});
  for(const status of ['completed','failed','unknown'])assert.throws(()=>check(rows,{...current,status}),held);
  for(const type of ['turn_aborted','task_complete','task_started'])
    assert.throws(()=>check([...rows,event(type,{turn_id:current.id})]),held);
  assert.throws(()=>check(rows.slice(0,-1)),held);
  assert.throws(()=>check(rows,{...current,id:'other'}),held);
  assert.throws(()=>check(rows,current,{...previous,id:'other'}),held);
  assert.throws(()=>check(rows,current,previous,60001),held);
  assert.throws(()=>check(rows,{...current,startedAt:current.startedAt+100}),held);
  const wrong=structuredClone(rows);wrong.at(-2).payload.thread_id='other';
  assert.throws(()=>check(wrong),held);
  const drift=structuredClone(rows);drift.at(-2).payload.thread_settings.cwd=root+'2';
  assert.throws(()=>check(drift),{name:'Review',message:'permissions'});
  const complete=[...rows,context('current'),event('task_complete',{turn_id:'current'})];
  assert.equal(check(complete,{...current,status:'completed'}).driftSinceVerification,false);
  complete.at(-2).payload.cwd=root+'2';
  assert.equal(check(complete).driftSinceVerification,true);
});

test('pending context does not submit, sync, open, or persist a hold',async()=>{
  const {runOnce}=await import('./worker.mjs');
  const binding={deviceId:'home',taskId:'hr',threadId:'thread',projectHash:'hash'};
  const device={id:'home',folder:'hr',threadId:'thread',projectHash:'hash',lastTurn:'previous'};
  for(const state of ['queued','accepted']){
    const calls=[];
    const api=async method=>{calls.push(method);return {device,task:{state}};};
    const result=await runOnce(binding,api,{inspect:async()=>{throw Object.assign(Error(),{name:'PendingTurnContext'});}});
    assert.deepEqual(calls,['poll']);
    assert.equal(result,'wait');
  }
});
test('device token cannot be sent to a plain HTTP or path-based target', () => {
  for (const url of ['http://example.org','https://user@example.org','https://example.org/path']) {
    assert.throws(()=>deviceApi(url,'token'));
  }
});
test('Windows DPAPI round trip under current user', {skip:process.platform!=='win32'}, () => {
  const value = 'проверка-' + randomBytes(32).toString('hex');
  const encrypted = protect(value);
  assert(!encrypted.includes(value));
  assert.equal(protect(encrypted,true),value);
});

test('reads full history across pages and does not send anything to Codex', async () => {
  const { readPages } = await import('./codex.mjs');
  const pages = [{data:[{id:'one'}],nextCursor:'two'}, {data:[{id:'two'}],nextCursor:null}];
  const call = async (method,params) => {
    assert.equal(method,'thread/turns/list');
    assert.equal(params.threadId,'thread');
    return pages[params.cursor==='two' ? 1 : 0];
  };
  assert.deepEqual(await readPages(call,'thread/turns/list',{threadId:'thread'}),[{id:'one'},{id:'two'}]);
});
test('refuses enrollment when the Windows folder differs from the server-relative task', async () => {
  const { validateBinding } = await import('./codex.mjs');
  assert.throws(()=>validateBinding({root,taskId:'other'}));
});

test('the agent records a permanent permission change even if the server is offline', async () => {
  const { tick } = await import('./agent.mjs');
  const { Review } = await import('./windows.mjs');
  const local = {deviceId:'home',taskId:'one',threadId:'chat',projectHash:'hash'};
  const device = {id:'home',folder:'one',threadId:'chat',projectHash:'hash'};
  let attempts = 0, persisted, reported;
  const adapter = () => ({
    inspect:async()=>{attempts++; throw new Review('version');},close:()=>{},
  });
  const api = async method => {
    if (method==='poll') return {device};
    throw Error('offline');
  };
  await assert.rejects(tick(local,api,v=>{persisted=v;},adapter),/offline/);
  assert.equal(persisted.reviewRequired,true);
  await tick(persisted,async (method,b)=>{ reported={method,b}; },()=>{},adapter);
  assert.equal(attempts,1);
  assert.deepEqual(reported,{method:'review',b:{reason:'version'}});
});

test('only a locally authenticated Codex session can send to the queue', async () => {
  const { requireLogin } = await import('./codex.mjs');
  await assert.rejects(requireLogin(async()=>({account:null})),/codex/);
  await requireLogin(async()=>({account:{type:'chatgpt'}}));
});
test('a busy status file cannot interrupt recovery or overwrite a later status',async t=>{
  const {statusReporter}=await import('./supervisor.mjs');
  const {mkdtempSync,readFileSync,readdirSync,renameSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {setTimeout:sleep}=await import('node:timers/promises');
  const path=await import('node:path');
  const dir=mkdtempSync(path.join(tmpdir(),'wo-status-'));
  t.after(()=>rmSync(dir,{recursive:true}));
  const file=path.join(dir,'supervisor-status.json');
  let blocked=2;
  const report=statusReporter(dir,(from,to)=>{
    if(blocked-->0)throw Object.assign(Error('busy'),{code:'EPERM'});
    renameSync(from,to);
  });
  report('checking',{checked:16});
  report('running',{checked:18});
  for(let i=0;i<50&&blocked>=0;i++)await sleep(20);
  assert.equal(JSON.parse(readFileSync(file)).state,'running');
  blocked=1;
  report('checking');
  report('stopped');
  await sleep(80);
  assert.equal(JSON.parse(readFileSync(file)).state,'stopped');
  assert.deepEqual(readdirSync(dir),['supervisor-status.json']);
});
test('service session shuts down on host EOF even when waiting for enrollment', {skip:process.platform!=='win32',timeout:15000},async t=>{
  const {spawn}=await import('node:child_process');
  const {fileURLToPath}=await import('node:url');
  const {mkdtempSync,readFileSync,realpathSync,rmSync,existsSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {setTimeout:sleep}=await import('node:timers/promises');
  const {once}=await import('node:events');
  const path=await import('node:path');
  const dir=mkdtempSync(path.join(realpathSync.native(tmpdir()),'wo-managed-'));
  const status=path.join(dir,'supervisor-status.json');
  const child=spawn(process.execPath,[fileURLToPath(new URL('./supervisor.mjs',import.meta.url)),'run',dir,'--service'],
    {windowsHide:true,stdio:['pipe','ignore','ignore']});
  const done=once(child,'exit');
  t.after(async()=>{
    if(child.exitCode===null){child.kill();await done;}
    rmSync(dir,{recursive:true});
  });
  for(let i=0;i<80;i++){
    if(existsSync(status)&&JSON.parse(readFileSync(status)).state==='waiting')break;
    await sleep(50);
  }
  assert.equal(JSON.parse(readFileSync(status)).reason,'baseline');
  child.stdin.end();
  assert.equal((await done)[0],0);
  assert.equal(JSON.parse(readFileSync(status)).state,'stopped');
});
test('the startup shortcut targets this agent and its encrypted state, without installing it', {skip:process.platform!=='win32'}, async () => {
  const { execFileSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const folder = mkdtempSync(path.join(tmpdir(),'webo login '));
  try {
    const script = fileURLToPath(new URL('./startup.ps1',import.meta.url));
    const env = {...process.env, WEBOTEST:folder, WEBOSCRIPT:script};
    const output = execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop'; . $env:WEBOSCRIPT -Action Status; " +
      "$lnk=Join-Path $env:WEBOTEST 'test.lnk'; $state=Join-Path $env:WEBOTEST 'key.dpapi'; " +
      "New-WebObsidianAgentShortcut -File $lnk -State $state; " +
      "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($lnk); " +
      "if(!(Test-Path -LiteralPath $s.TargetPath)){throw 'Missing EXE'}; " +
      "$s.TargetPath; $s.Arguments"
    ],{env,encoding:'utf8',windowsHide:true});
    assert.match(output,/agent\.mjs/);
    assert.match(output,/run /);
    assert.match(output,/key\.dpapi/);
    assert.match(output,/WebObsidianSession-[A-F0-9]+\.exe/);
    assert.doesNotMatch(output,/powershell\.exe|-Command/i);
    const {readFileSync}=await import('node:fs');
    const exe=readFileSync(path.join(folder,output.match(/WebObsidianSession-[A-F0-9]+\.exe/)[0]));
    assert.equal(exe.readUInt16LE(exe.readUInt32LE(60)+24+68),2,'Windows GUI subsystem');
  } finally { rmSync(folder,{recursive:true,force:true}); }
});

test('HTTP diagnostics identify NAS errors without logging arbitrary server replies', async t => {
  const request = deviceApi('https://vault.example','placeholder');
  const fetch = t.mock.method(globalThis,'fetch');
  for (const [status, reason, expected] of [
    [409,'access','access'], [409,'filesystem','filesystem'], [503,'storage_offline','storage_offline'],
    [409,'private details',undefined],
  ]) {
    fetch.mock.mockImplementation(async()=>Response.json({error:reason},{status}));
    await assert.rejects(request('poll'), e=>{
      assert.equal(e.status,status);
      assert.equal(e.reason,expected);
      assert(!JSON.stringify(e).includes('private details'));
      return true;
    });
  }
});

test('a second chat obtains its own code and never forwards the parent credential to connect',async t=>{
  const {linkSibling}=await import('./codex.mjs');
  const {randomUUID}=await import('node:crypto');
  const chat=randomUUID(),threadId=randomUUID(),probeTurn=randomUUID();
  const parent={origin:'https://vault.example',token:'parent-only',root,taskId:'Тест',threadId:randomUUID(),
    mode:'pilot',userHash:'b'.repeat(64),projectHash:'a'.repeat(64),autoOpen:true};
  const calls=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    calls.push([url.slice(parent.origin.length),options.headers.Authorization,JSON.parse(options.body)]);
    return Response.json(calls.length===1?{code:'single-use'}:{deviceId:chat,token:'child-only'});
  });
  const deps={
    inspect:async dir=>{
      assert.equal(dir,root);
      return {userHash:parent.userHash,projectHash:parent.projectHash};
    },
    register:async (local,api,code)=>{
      assert.equal(local.threadId,threadId);
      assert.equal(local.probeTurn,probeTurn);
      assert.equal(local.autoOpen,true);
      assert.equal(local.token,undefined);
      return api('connect',{code,folder:local.taskId,threadId:local.threadId});
    },
  };
  const link=(p=parent,d=deps)=>linkSibling(p,chat,threadId,probeTurn,d);
  await assert.rejects(link({...parent,reviewRequired:true}),/binding/);
  await assert.rejects(link({...parent,threadId}),/binding/);
  await assert.rejects(link({...parent,projectHash:'c'.repeat(64)}),/configuration/);
  assert.equal(calls.length,0);
  assert.deepEqual(await link(),{deviceId:chat,token:'child-only'});
  assert.deepEqual(calls,[
    ['/api/codex/device/chat-code','Bearer parent-only',{chat,threadId}],
    ['/api/codex/device/connect',undefined,{code:'single-use',folder:'Тест',threadId}],
  ]);
  await assert.rejects(link(parent,{...deps,register:async()=>({deviceId:randomUUID()})}),/binding/);
});

test('auto-open only builds a Codex URL from a canonical local thread ID', async () => {
  const { desktopThreadUrl } = await import('./windows.mjs');
  const id = '01900000-0000-7000-8000-000000000123';
  assert.equal(desktopThreadUrl(id),'codex://threads/'+id);
  for (const bad of [undefined, 'not-a-uuid', '-'.repeat(36), id + '?text=test', id+'\n', 'file:///local']) {
    assert.throws(()=>desktopThreadUrl(bad));
  }
});

test('Desktop memory is limited to a recent active turn with the exact native user skill',async()=>{
  const {liveMemoryTurn}=await import('./windows.mjs');
  const {homedir}=await import('node:os');
  const {join}=await import('node:path');
  const skill={type:'skill',name:'sap-memory',path:join(homedir(),'.codex','skills','sap-memory','SKILL.md')};
  const question={type:'text',text:'$sap-memory ZTEST'};
  const input=(...content)=>({type:'userMessage',content});
  const row={id:'a',status:'inProgress',startedAt:100,items:[input(question,skill)]};
  const rows=[{type:'turn_context',payload:{turn_id:'a'}}];
  const check=(patch={},events=rows)=>liveMemoryTurn(events,{...row,...patch},105000);
  assert(check());
  for(const change of [{startedAt:-900},{status:'completed'},{status:'failed'},{id:'b'},{items:[]},
    {items:[input(question)]},{items:[input(question,{...skill,path:'local'})]},
    {items:[input({...question,text:'[WebObsidian id]'},skill)]}])assert(!check(change));
  for(const type of ['turn_aborted','task_complete','task_started'])
    assert(!check({},[...rows,{type:'event_msg',payload:{type}}]));
});

test('SAP input only resolves fixed user skills, matching the catalog, queue and Desktop turn exactly',async()=>{
  const {sapInputs,skillsAvailable,matchesInput}=await import('./sap-skills.mjs');
  for(const bad of ['sap-xdp',null,['sap-badi','sap-badi'],['../sap-abap'],['sap-other'],[{name:'sap-xdp',path:'x'}]]){
    assert.equal(sapInputs(bad),null);
  }
  const skills=sapInputs(['sap-abap','sap-badi','sap-xdp','sap-abapgit']);
  const installed=skills.map(s=>({...s,enabled:true,scope:'user'}));
  const catalog=entries=>({data:[{cwd:root,skills:entries}]});
  assert.equal(skillsAvailable(catalog(installed),root,skills),true);
  for(const override of [{scope:'repo'},{enabled:false},{path:'other'}]){
    assert.equal(skillsAvailable(catalog([{...installed[0],...override},...installed.slice(1)]),root,skills),false);
  }
  assert.equal(skillsAvailable(catalog([...installed,installed[0]]),root,skills),false);
  const input=[{type:'text',text:'T'},...skills];
  assert.equal(matchesInput(input,'T',skills),true);
  assert.equal(matchesInput(input,'T'),false);
  assert.equal(matchesInput([...input].reverse(),'T',skills),false);
  assert.equal(matchesInput([input[0],{...skills[0],path:'other'},...skills.slice(1)],'T',skills),false);
});

test('auto-open checks the exact queue entry and latest turn again before launching', async () => {
  const { stillWaiting } = await import('./codex.mjs');
  const expected = {queueId:'q',clientId:'c',text:'prompt',lastTurn:'last'};
  const q = {id:'q',clientUserMessageId:'c',input:[{type:'text',text:'prompt'}]};
  const last = {id:'last',status:'completed'};
  const check = (entries,latest=last) => stillWaiting(async (method,params)=>{
    assert.equal(params.threadId,'chat');
    if (method==='thread/queue/list') return {data:entries};
    assert.equal(method,'thread/turns/list');
    assert.equal(params.sortDirection,'desc');
    return {data:[latest]};
  },'chat',expected);
  assert.equal(await check([q]),true);
  assert.equal(await check([]),false);
  assert.equal(await check([q,q]),false);
  assert.equal(await check([{...q,clientUserMessageId:'another'}]),false);
  assert.equal(await check([{...q,input:[{type:'text',text:'different'}]}]),false);
  assert.equal(await check([{...q,id:'different'}]),false);
  assert.equal(await check([q],{...last,id:'newer'}),false);
  assert.equal(await check([q],{...last,status:'inProgress'}),false);
  const {sapInputs}=await import('./sap-skills.mjs');
  expected.skills=sapInputs(['sap-badi']);
  assert.equal(await check([q]),false);
  assert.equal(await check([{...q,input:[...q.input,...expected.skills]}]),true);
  assert.equal(await check([{...q,input:[...q.input,...sapInputs(['sap-abap'])]}]),false);
});

test('Windows auto-open command applies to just the selected binding, without changing its credentials', {skip:process.platform!=='win32'}, async () => {
  const { execFileSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { mkdtempSync, rmSync, writeFileSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const folder = mkdtempSync(path.join(tmpdir(),'webo-toggle-'));
  const cli = fileURLToPath(new URL('./agent.mjs',import.meta.url));
  try {
    const state = path.join(folder,'device.dpapi');
    const config = {deviceId:'home',token:'test-only',threadId:'test'};
    const run = value=>execFileSync(process.execPath,[cli,'auto-open',value,state],{
      encoding:'utf8',windowsHide:true,stdio:'pipe',
    }).trim();
    writeFileSync(state,protect(JSON.stringify(config)));
    assert.equal(run('status'),'auto-open off');
    writeFileSync(state,protect(JSON.stringify({...config,autoOpen:true})));
    assert.equal(run('status'),'auto-open on');
    assert.equal(run('off'),'auto-open off');
    assert.equal(run('status'),'auto-open off');
    assert.throws(()=>run('unknown'));
    assert.equal(run('on'),'auto-open on');
    assert.equal(run('status'),'auto-open on');
    const saved = JSON.parse(protect(readFileSync(state,'utf8'),true));
    assert.equal(saved.token,config.token);
    assert.equal(saved.threadId,config.threadId);
    writeFileSync(state,protect(JSON.stringify({...config,deviceId:'different'})));
    assert.equal(run('status'),'auto-open off');
    writeFileSync(state,protect(JSON.stringify({...config,autoOpen:true})));
    writeFileSync(state+'.auto-open','invalid');
    assert.equal(run('status'),'auto-open off');
  } finally { rmSync(folder,{recursive:true,force:true}); }
});
test('article paths resolve from the verified UNC folder and external paths are rejected',()=>{
  const task={requestId:'id',prompt:'question'};
  const root='\\\\NAS\\vault\\HR-0042';
  assert.equal(queueMessage(task,root),'[WebObsidian id]\nquestion');
  const resolve=sourcePaths=>queueMessage({...task,sourcePaths},root);
  assert.ok(resolve(['Задача.md','вложения/вход.txt']).endsWith(root+'\\Задача.md\n'+root+'\\вложения\\вход.txt'));
  for (const p of ['../other.txt','/etc/note.md','\\\\other\\folder\\x.txt','D:/file.md','a/file.pdf','folder/.codex/x.md','a\\b.md','a\nb.md']) {
    assert.equal(resolve([p]),null);
  }
});
