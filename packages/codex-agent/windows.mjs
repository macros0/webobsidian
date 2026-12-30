import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';

const codexHome = path.join(homedir(),'.codex');
const key = p => p.replace(/^\\\\\?\\UNC\\/i,'\\\\').toLowerCase();
const groups = ['apply_patch','clock','exec_command','goals','image_gen','list_agent_models',
  'list_mcp_resource_templates','list_mcp_resources','message_user','multi_agent_v1',
  'read_mcp_resource','view_image','write_stdin'];
// A local app-server turn has no delegation tools. Accept exactly the two
// measured inventories. Do not ignore unrecognized or missing groups.
const localGroups=groups.filter(g=>g!=='list_agent_models' && g!=='multi_agent_v1');
export function verifiedInventory(value){
  return [groups,localGroups].some(expected=>JSON.stringify(value)===JSON.stringify(expected));
}

export class Review extends Error { name = 'Review'; }

export function desktopThreadUrl(threadId) {
  if (typeof threadId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(threadId)) {
    throw new Review('binding');
  }
  return 'codex://threads/' + threadId;
}

export function openDesktopThread(threadId) {
  // Only the pinned local ID is passed to the registered URI handler.
  powershell('Start-Process -FilePath ([Console]::In.ReadToEnd()) -ErrorAction Stop',desktopThreadUrl(threadId));
}

function powershell(code,input) {
  const exe = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  return execFileSync(exe,['-NoLogo','-NonInteractive','-NoProfile','-Command',"$ErrorActionPreference='Stop';"+code],{
    input,encoding:'utf8',windowsHide:true,timeout:15000,stdio:['pipe','pipe','ignore'],
  }).trim();
}

// The command line never contains the agent key or pairing secret.
export function protect(value, decrypt = false) {
  const input = decrypt ? value : Buffer.from(value,'utf8').toString('base64');
  const op = decrypt ? 'Unprotect' : 'Protect';
  const output = powershell('Add-Type -AssemblyName System.Security;' +
    '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd());' +
    '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::'+op+'($b,$null,"CurrentUser"))', input);
  return decrypt ? Buffer.from(output,'base64').toString('utf8') : output;
}

export function desktop() {
  const info = JSON.parse(powershell('[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);' +
    'Get-AppxPackage -Name OpenAI.Codex | Select-Object InstallLocation,Version,PackageFamilyName,'+
    'IsDevelopmentMode,@{n="Signature";e={[string]$_.SignatureKind}},@{n="Health";e={[string]$_.Status}} | ConvertTo-Json -Compress'));
  const exe = path.join(info.InstallLocation,'app','resources','codex.exe');
  return {exe, desktopVersion:info.Version, family:info.PackageFamilyName, signature:info.Signature,
    healthy:info.Health==='Ok' && info.IsDevelopmentMode===false,location:info.InstallLocation};
}

const diagnosticCodes = new Set([
  'access','filesystem','configuration','storage_offline','offline','pairing','device',
  'change_password','conflict','binding','codex_unavailable','invalid_input',
  'outside_roots','existing_profile','rules_conflict',
]);

export function deviceApi(origin, token) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin) throw Error('origin');
  return async (method, body = {}) => {
    const headers = {'Content-Type':'application/json'};
    if (token) headers.Authorization = 'Bearer ' + token;
    const r = await fetch(origin + '/api/codex/device/' + method, {
      method:'POST', headers, body:JSON.stringify(body), redirect:'error', signal:AbortSignal.timeout(30000),
    });
    if (!r.ok) {
      // Only expose known error categories. Proxy errors can contain private text.
      const body = await r.json().catch(()=>null);
      const reason = diagnosticCodes.has(body?.error) ? body.error : undefined;
      throw Object.assign(Error('http'),{status:r.status,reason});
    }
    return r.json();
  };
}

export function validConfig(c, root) {
  const p = c.permissions?.wo_stage0;
  const entries = Object.entries(p?.filesystem ?? {}).filter(([,v])=>v != null);
  const plugins = ['unified-computer-use','chrome','computer-use','browser','codex-app-tools']
    .map(name => name + '@openai-bundled').concat('codex-security@openai-curated-remote');
  return c.approval_policy === 'never' && c.default_permissions === 'wo_stage0' &&
    c.windows?.sandbox === 'mxc' && c.web_search === 'disabled' && c.features?.prefer_mxc === true &&
    ['artifact','apps','browser_use','computer_use','in_app_browser','memories'].every(k => c.features[k] === false) &&
    c.apps?._default?.enabled === false && c.mcp_servers?.node_repl?.enabled === false &&
    c.mcp_servers?.artifact_session?.enabled === false && Object.values(c.mcp_servers).every(v=>v.enabled===false) &&
    plugins.every(n=>c.plugins?.[n]?.enabled === false) &&
    p?.network?.enabled === false && !p.extends && entries.length === 2 &&
    p.filesystem[':minimal'] === 'read' && entries.some(([k,v])=>key(k) === key(root) && v === 'write');
}

export function policyRights(p) {
  const entries = p.file_system.entries;
  const reads = entries.filter(v=>v.access==='read').map(v=>v.path);
  const writes = entries.filter(v=>v.access==='write' && v.path.type==='path').map(v=>v.path.path);
  const restrictedReads = p.type === 'managed' && p.file_system.type === 'restricted' &&
    entries.length === writes.length + reads.length && reads.some(x=>x.type==='special' && x.value.kind==='minimal') &&
    reads.every(x=> x.type==='special' ? x.value.kind==='minimal' :
      x.type==='path' && path.dirname(x.path)===path.join(codexHome,'tmp','arg0-windows') &&
      /^codex-arg0[A-Za-z0-9]+$/.test(path.basename(x.path)));
  return {network:p.network,restrictedReads,writes};
}

export function readRights(s) {
  return {profile:s.active_permission_profile.id,approval:s.approval_policy,cwd:s.cwd,...policyRights(s.permission_profile)};
}

export function inspectJournal(rows, binding, latest) {
  const start = rows.findIndex(r=>r.type==='turn_context' && r.payload.turn_id===binding.probeTurn);
  if (start < 0) throw new Review('verification');
  const after = rows.slice(start);
  const stop = after.findIndex(r=>r.type==='event_msg' && r.payload.type==='task_complete');
  const probe = after.slice(0,stop).filter(r=>r.type==='response_item').map(r=>r.payload);
  const call = probe.find(p=>p.type==='custom_tool_call' && p.name==='exec' && p.input.includes('ALL_TOOLS'));
  const output = probe.find(p=>p.type==='custom_tool_call_output' && p.call_id===call?.call_id);
  const inventory = output?.output?.find(block => block.text?.trim().startsWith('['))?.text;
  if (stop < 0 || !call || !inventory || !verifiedInventory(JSON.parse(inventory))) {
    throw new Review('verification');
  }
  const settings = r=>r.type==='event_msg' && r.payload.type==='thread_settings_applied';
  const last = rows.findLast(settings)?.payload;
  const turn = after.findLast(r=>r.type==='turn_context')?.payload;
  if (last?.thread_id !== binding.threadId || turn?.turn_id !== latest) throw new Review('thread');
  const drift = after.filter(r=>settings(r) || r.type==='turn_context').some(r=>{
    const s = readRights(r.payload.thread_settings ?? r.payload);
    return s.profile!=='wo_stage0' || s.network!=='restricted' || s.approval!=='never' ||
      !s.restrictedReads || key(s.cwd)!==key(binding.root) || s.writes.length!==1 || key(s.writes[0])!==key(binding.root);
  });
  const denied = after.some(r=>r.type==='response_item' && (
    ['mcp_tool_call','web_search_call'].includes(r.payload.type) ||
    (r.payload.type==='custom_tool_call' && /tools\.(mcp__|web__)/.test(r.payload.input))));
  return { lastSettings:readRights(last.thread_settings),lastTurn:readRights(turn),driftSinceVerification:drift || denied };
}

// A change only wakes the scheduler. No filesystem stamp authorizes a turn.
export async function journalStamp(file) {
  const s=await fs.lstat(file,{bigint:true});
  if(!s.isFile() || s.size>67108864n)throw new Review('verification');
  return [s.dev,s.ino,s.ctimeNs,s.mtimeNs,s.size].join(':');
}

export async function journalRows(thread, binding, observe) {
  const sessions = path.join(codexHome,'sessions') + path.sep;
  if (!thread.path || !path.toNamespacedPath(thread.path).startsWith(path.toNamespacedPath(sessions)) ||
      !thread.path.endsWith('-' + binding.threadId + '.jsonl')) throw new Review('thread');
  const real = await fs.realpath(thread.path);
  if (!path.resolve(real.replace(/^\\\\\?\\/,'')).startsWith(sessions)) throw new Review('thread');
  const stamp=await journalStamp(real);
  observe?.({file:real,stamp});
  return (await fs.readFile(real,'utf8')).trim().split('\n').map(l=>JSON.parse(l));
}

// A second Desktop reader can report an unfinished turn as interrupted.
// Require a fresh, unterminated journal entry plus a native user skill input.
export function liveMemoryTurn(rows,turn,now=Date.now()){
  if(!turn || turn.status==='completed' || turn.status==='failed' || !turn.startedAt ||
      turn.startedAt*1000>now+5000 || now-turn.startedAt*1000>=600000)return false;
  const users=turn.items.filter(i=>i.type==='userMessage');
  if(users.length!==1)return false;
  const inputs=users[0].content;
  if(inputs.some(p=>p.type==='text' && p.text.includes('[WebObsidian ')))return false;
  const skill=inputs.filter(i=>i.type==='skill' && i.name==='sap-memory');
  if(skill.length!==1 || skill[0].path!==path.join(codexHome,'skills','sap-memory','SKILL.md'))return false;
  const context=rows.findLastIndex(r=>r.type==='turn_context');
  if(context<0 || rows[context].payload.turn_id!==turn.id)return false;
  return !rows.slice(context+1).some(r=>r.type==='event_msg' &&
    ['task_complete','turn_aborted','task_started'].includes(r.payload.type));
}

// A cold Desktop start can publish task_started before the corresponding
// turn_context. A pending result never supplies permissions or a sync cursor.
// Retry from a fresh poll only for one unambiguous, recent transition.
export function inspectLiveJournal(rows,binding,latest,previous,now=Date.now()){
  const context=rows.findLastIndex(r=>r.type==='turn_context');
  if(context<0 || rows[context].payload.turn_id===latest.id ||
     previous?.status!=='completed' || previous.id!==rows[context].payload.turn_id ||
     !['inProgress','interrupted'].includes(latest.status) || !latest.id)
    return inspectJournal(rows,binding,latest.id);

  const events=rows.slice(context+1).filter(r=>r.type==='event_msg' &&
    ['task_started','turn_aborted','task_complete'].includes(r.payload.type));
  const [done,start]=events;
  const at=Date.parse(start?.timestamp);
  if(events.length!==2 || done.payload.type!=='task_complete' || done.payload.turn_id!==previous.id ||
     start.payload.type!=='task_started' || start.payload.turn_id!==latest.id ||
     !Number.isFinite(at) || !Number.isFinite(latest.startedAt) ||
     Math.abs(at-latest.startedAt*1000)>5000 || now<at-5000 || now-at>=60000)
    throw new Review('thread');

  const audit=inspectJournal(rows,binding,previous.id);
  if(audit.driftSinceVerification)throw new Review('permissions');
  throw Object.assign(Error('waiting for turn context'),{name:'PendingTurnContext'});
}

export async function journal(thread, binding, latest, observe, previous) {
  const rows=await journalRows(thread,binding,observe);
  const rights=inspectLiveJournal(rows,binding,latest,previous);
  return {rights,memoryTurn:liveMemoryTurn(rows,latest)?latest.id:undefined};
}

// Desktop regenerates this local pipe at startup. Keep the full checksum for
// enrollment. Only a single canonical UUID in the disabled server's env may vary.
function pinnedHashes(bytes) {
  const hashes = {userHash:createHash('sha256').update(bytes).digest('hex')};
  const text = bytes.toString('latin1'); // byte-preserving, including BOM and CRLF
  if (text.includes('"""') || text.includes("'''")) return hashes;
  const field = /^SKY_CUA_NATIVE_PIPE_DIRECTORY = '\\\\\.\\pipe\\codex-computer-use-([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})'$/gm;
  const matches = [...text.matchAll(field)];
  if (matches.length !== 1) return hashes;
  const [entry] = matches;
  const section = text.slice(0,entry.index).split(/\r?\n/).findLast(line=>line.trimStart().startsWith('['));
  if (section !== '[mcp_servers.node_repl.env]') return hashes;
  const start = entry.index + entry[0].indexOf(entry[1]);
  const fingerprint = createHash('sha256').update(bytes.subarray(0,start))
    .update('<pipe-uuid>').update(bytes.subarray(start+entry[1].length)).digest('hex');
  return {...hashes,userPipeInvariantHash:fingerprint};
}

// Desktop writes the active chat's model preferences at the start of the
// user file. Only normalize that exact header, never provider, profile or
// tool settings. Keep the unmodified checksum for enrollment and old clients.
export function userConfigHashes(bytes) {
  const saved=pinnedHashes(bytes);
  const raw=bytes.toString('latin1');
  if(raw.includes('"""') || raw.includes("'''"))return saved;
  const header=/^model = "gpt-[a-z0-9][a-z0-9.-]{0,62}"(\r?\n)model_reasoning_effort = "(?:minimal|low|medium|high|xhigh|max|ultra|persistent)"(?=\r?\n|$)/;
  if(!header.test(raw))return saved;
  const stable=raw.replace(header,'model = "<model>"$1model_reasoning_effort = "<effort>"');
  const h=pinnedHashes(Buffer.from(stable,'latin1'));
  return {...saved,userAccessHash:h.userPipeInvariantHash??h.userHash};
}

// Desktop adds these standalone sections when the owner opens a project.
// Pin existing entries as well, so removing trust still requires review.
export function projectTrustHashes(bytes,areas){
  if(!areas?.length)return {};
  const text=bytes.toString('utf8');
  if(!Buffer.from(text).equals(bytes) || text.includes('"""') || text.includes("'''"))return {};
  const trustedGroups=[];
  const stripped=text.replace(/^\[projects\.'([^'\r\n]+)'\]\r?\ntrust_level = "trusted"\r?\n\r?\n(?=\[|(?![\s\S]))/gm,
    (entry,folder)=>{
      if(!areas.some(area=>folder===area || folder.startsWith(area+'\\')) ||
         !folder.startsWith('\\\\') || path.normalize(folder)!==folder ||
         folder.slice(2).split('\\').some(s=>!s || s.startsWith('.') || /[. ]$|[~:*?"<>|\x00-\x1f]/.test(s)))return entry;
      trustedGroups.push(createHash('sha256').update(entry).digest('hex'));
      return '';
    });
  const h=userConfigHashes(Buffer.from(stripped));
  return {trustedGroups,userGroupInvariantHash:h.userPipeInvariantHash??h.userHash,
    userGroupAccessHash:h.userAccessHash};
}

export async function inspectWindows(root,pristine=false,areas) {
  if (!/^\\\\[^\\.?\s][^\\]*\\[^\\]+\\[^\\]/.test(root) || path.normalize(root)!==root) throw new Review('filesystem');
  try {
    let current = root;
    while (current !== path.parse(current).root) {
      if (!(await fs.lstat(current)).isDirectory() || key(await fs.realpath(current))!==key(current)) throw new Review('filesystem');
      current = path.dirname(current);
    }
    const pending = [root];
    let count = 0;
    while (pending.length) {
      const file = pending.pop();
      const stat = await fs.lstat(file);
      if (++count>10000 || stat.isSymbolicLink() || key(await fs.realpath(file))!==key(file)) throw new Review('filesystem');
      if (stat.isDirectory()) {
        for (const name of await fs.readdir(file)){
          if(pristine && /^(?:\.codex|\.agents|\.git|agents(?:\.override)?\.md)$/i.test(name))throw new Review('configuration');
          pending.push(path.join(file,name));
        }
      } else if (!stat.isFile() || stat.nlink!==1) throw new Review('filesystem');
    }
    const hash = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
    const config=await fs.readFile(path.join(codexHome,'config.toml'));
    return {windows:'clean',projectHash:pristine?undefined:await hash(path.join(root,'.codex','config.toml')),
      ...userConfigHashes(config),...projectTrustHashes(config,areas)};
  } catch (e) {
    if (e instanceof Review) throw e;
    if (['EACCES','EPERM','ELOOP'].includes(e.code)) throw new Review('filesystem');
    throw Error('storage');
  }
}
