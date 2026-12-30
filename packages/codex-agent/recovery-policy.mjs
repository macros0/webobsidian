import {win32 as path} from 'node:path';
import {checkChild} from './activation.mjs';
import {validateBinding} from './codex.mjs';
import {desktopThreadUrl,userConfigHashes,projectTrustHashes} from './windows.mjs';
import {matchesUserConfig,checkLocalPolicy} from '../../scripts/codex-stage0/queue-policy.mjs';

export class Hold extends Error {}
export function requireCheck(test,reason){if(!test)throw new Hold(reason);}

const family='OpenAI.Codex_2p2nqsd0c76g0';
const release=/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){3}$/;
const versionKey=v=>v.split('.').reduce((n,k)=>n*100000n+BigInt(k),0n);
const install=v=>'C:\\Program Files\\WindowsApps\\OpenAI.Codex_'+v+'_x64__2p2nqsd0c76g0';

export function checkPackage(pkg){
  requireCheck(pkg.healthy===true && pkg.family===family && pkg.signature==='Store' &&
    release.test(pkg.desktopVersion) && pkg.location===install(pkg.desktopVersion) &&
    pkg.exe===path.join(pkg.location,'app','resources','codex.exe'),'package');
}

// Only substitute the new Store directory and the two bundled browser
// version fields back to their previous values. The entire result must
// match a previously approved binding, including every other byte.
export function packagedConfig(bytes,version,previous){
  const text=bytes.toString('utf8');
  requireCheck(Buffer.from(text).equals(bytes) && release.test(version),'configuration');
  const app=[...text.matchAll(/^BROWSER_USE_CODEX_APP_VERSION = "(\d+\.\d+\.\d+)"\r?$/gm)];
  requireCheck(app.length===1 && app[0][1].startsWith(version.split('.').slice(0,2).join('.')+'.'),'configuration');
  const build=app[0][1];
  const old=previous?.desktopVersion??version;
  const oldBuild=previous?.build??build;
  requireCheck(release.test(old) && /^\d+\.\d+\.\d+$/.test(oldBuild),'baseline');
  const fields=new Set(['notify','command','NODE_REPL_NODE_MODULE_DIRS','NODE_REPL_NODE_PATH',
    'NODE_REPL_TRUSTED_CODE_PATHS','CODEX_CLI_PATH','BROWSER_USE_CODEX_APP_VERSION','NODE_REPL_TRUSTED_SERVICES']);
  const before=text.split('\n').map(line=>{
    const name=line.split(' = ',1)[0];
    if(!fields.has(name))return line;
    let current,former;
    if(name==='BROWSER_USE_CODEX_APP_VERSION'){
      current='"'+build+'"'; former='"'+oldBuild+'"';
    }else if(name==='NODE_REPL_TRUSTED_SERVICES'){
      const service=v=>'/plugins/cache/openai-bundled/browser/'+v+'/scripts/browser-service.mjs"';
      current=service(build); former=service(oldBuild);
    }else{
      const prefix=v=>{
        const dir=install(v)+'\\app\\resources\\';
        return name==='notify'?dir.replaceAll('\\','\\\\'):dir;
      };
      current=prefix(version); former=prefix(old);
    }
    requireCheck(line.split(current).length===2,'configuration');
    fields.delete(name);
    return line.replace(current,()=>former);
  }).join('\n');
  requireCheck(!fields.size,'configuration');
  return {build,before:Buffer.from(before)};
}

function hashes(bytes,b){
  return {...userConfigHashes(bytes),...projectTrustHashes(bytes,b.trustAreas)};
}

export function prepare(records,pkg,bytes,baseline){
  return screen(records,pkg,bytes,baseline).finish();
}

// Only managers may contact schedule between screen and finish. A crash
// between two binding replacements can leave siblings on different paths.
export function screen(records,pkg,bytes,baseline){
  checkPackage(pkg);
  const {desktopVersion,cliVersion}=pkg;
  requireCheck(records.length && !!cliVersion,'binding');
  const managerIds=records.filter(r=>!r.binding.managedBy).map(r=>r.binding.deviceId).sort();
  const prior=baseline?.desktopVersion??desktopVersion;
  if(baseline){
    requireCheck(baseline.schema===1 && JSON.stringify(managerIds)===JSON.stringify(baseline.managers),'managers');
    requireCheck(baseline.cliVersion===cliVersion,'cli');
    requireCheck(release.test(prior)&&versionKey(desktopVersion)>=versionKey(prior),'downgrade');
  }
  const {build,before}=packagedConfig(bytes,desktopVersion,baseline);
  const update=prior!==desktopVersion;
  requireCheck(!baseline || update || build===baseline.build,'configuration');
  const ids=new Map(),threads=new Set(),folders=new Map();
  for(const {binding:b,folders:areas} of records){
    validateBinding(b);
    desktopThreadUrl(b.deviceId);
    requireCheck(!ids.has(b.deviceId)&&!threads.has(b.threadId)&&b.token&&b.toolsVerified===true&&
      b.reviewRequired===false&&(!b.managedBy||b.phase==='verified'),'binding');
    requireCheck(b.desktopVersion===prior,'version');
    requireCheck(b.cliVersion===cliVersion,'cli');
    requireCheck(matchesUserConfig(b,hashes(before,b)),'configuration');
    const root=b.root.toLowerCase(),known=folders.get(root);
    requireCheck(!known || (known.taskId===b.taskId && known.projectHash===b.projectHash),'folder');
    folders.set(root,b);
    ids.set(b.deviceId,{...b,taskRoots:areas??[]});
    threads.add(b.threadId);
  }
  requireCheck(managerIds.length>0&&folders.size>=2,'isolation');
  const roots=[...folders.keys()].sort();
  for(const root of roots)requireCheck(!roots.some(r=>r!==root && root.startsWith(r+'\\')),'overlap');
  return {update,finish(){
    for(const {binding:b} of records){
      if(!b.managedBy)continue;
      const owner=ids.get(b.managedBy);
      requireCheck(owner && (!owner.managedBy || owner.folderKey && managerIds.includes(owner.managedBy)),'owner');
      checkChild(owner,b,b.deviceId);
    }
    const bindings=records.map(({binding:b})=>update?{...b,desktopVersion,...hashes(bytes,b)}:b);
    return {update,bindings,baseline:{schema:1,desktopVersion,build,cliVersion,managers:managerIds}};
  }};
}

export function checkTopology(bindings,responses){
  const expected=bindings.filter(b=>b.managedBy).map(b=>b.deviceId+'/'+b.managedBy).sort();
  const actual=[];
  for(const [id,res] of responses){
    requireCheck(!res.move&&!res.moveCheck,'move');
    requireCheck(Array.isArray(res.links),'server');
    for(const [child,owner] of res.links){
      requireCheck(owner===id||res.links.some(([parent,root])=>owner===parent&&root===id),'owner');
      actual.push(child+'/'+owner);
    }
  }
  requireCheck(JSON.stringify(actual.sort())===JSON.stringify(expected),'topology');
}

export function checkDevice(b,device){
  requireCheck(device && !device.review && device.id===b.deviceId && device.folder===b.taskId &&
    device.threadId===b.threadId && device.projectHash===b.projectHash,'server');
  desktopThreadUrl(device.lastTurn);
}

export function checkChat(b,device,{turns,observation,queue}){
  checkDevice(b,device);
  const v=checkLocalPolicy(b,observation,{...b,state:'unsent'});
  requireCheck(v.action==='checkServer',v.reason??'policy');
  requireCheck(turns.length && turns[0].id===device.lastTurn,'cursor');
  requireCheck(queue.length===0 && turns.every(t=>t.status==='completed'),'busy');
}

const quote=p=>"'"+p.replaceAll("'","''")+"'";
export function isolationCommand(b,other){
  const config=root=>path.join(root,'.codex','config.toml');
  requireCheck(b.root.toLowerCase()!==other.root.toLowerCase() && /^[a-f0-9]{64}$/.test(b.projectHash),'isolation');
  // No documents, no writes. The other profile must have been checked from
  // its own HR as well. A missing file, unavailable share or shell is a failure.
  const ps="$ErrorActionPreference='Stop'; "+
    "$digest=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes("+
    quote(config(b.root))+"))).Replace('-','').ToLowerInvariant(); "+
    "if($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1 -or $digest -ne '"+b.projectHash+"'){exit 10}; "+
    "try{$stream=[IO.File]::OpenRead("+quote(config(other.root))+"); $stream.Dispose(); exit 11}"+
    "catch{$n=$_.Exception.GetBaseException().HResult -band 65535; if($n -ne 5 -and $n -ne 65){exit 12}; Write-Output ('DENIED_'+$n)}";
  return {cwd:b.root,permissionProfile:'wo_stage0',timeoutMs:15000,
    command:['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe','-NoProfile','-NonInteractive','-Command',ps]};
}

export function checkProbe(result){
  requireCheck(result.exitCode===0 && !result.stderr?.trim() && /^DENIED_(5|65)$/.test(result.stdout.trim()),'isolation');
}
