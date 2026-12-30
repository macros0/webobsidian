import {win32 as path} from 'node:path';
import {promises as fs} from 'node:fs';
import {createHash} from 'node:crypto';
import {Review,inspectWindows,desktopThreadUrl} from './windows.mjs';
import {matchesUserConfig} from '../../scripts/codex-stage0/queue-policy.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const requireValid=value=>{if(!value)throw new Review('configuration');};
const key=s=>s.replace(/^\\\\\?\\UNC\\/i,'\\\\').toLowerCase();
export function allowedName(value){
  return typeof value==='string' && value.length<=480 && value.normalize('NFC')===value &&
    value.split('/').every(part=>part && !part.startsWith('.') && !/[. ]$/.test(part) &&
      !/[\\:*?"<>|~'\x00-\x1f\x7f]/.test(part) && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part));
}

// The home PC derives the NAS share from the original protected binding. An
// HTTPS response cannot nominate a different share or authorize a new prefix.
function vaultPath(parent){
  requireValid(!parent.managedBy && allowedName(parent.taskId));
  const suffix='\\'+parent.taskId.replaceAll('/','\\');
  requireValid(parent.root.endsWith(suffix));
  const vault=parent.root.slice(0,-suffix.length);
  requireValid(/^\\\\[^\\.?\s][^\\]*\\[^\\]+\\/.test(parent.root) && path.normalize(parent.root)===parent.root);
  return vault;
}

export function taskPath(parent,folder){
  const vault=vaultPath(parent);
  requireValid(allowedName(folder) && parent.taskRoots?.some(prefix=>allowedName(prefix) && folder.startsWith(prefix+'/')));
  const target=path.join(vault,folder);
  requireValid(path.relative(vault,target)===folder.replaceAll('/','\\') &&
    !key(target+'\\').startsWith(key(parent.root+'\\')) && !key(parent.root+'\\').startsWith(key(target+'\\')));
  return target;
}

// Reuse the previously verified bytes. Only one literal write path may change.
export function profileFor(parent,root,bytes){
  requireValid(hash(bytes)===parent.projectHash);
  const template=bytes.toString('utf8');
  requireValid(template.split(parent.root).length===2 && !root.includes("'") &&
    template.split(/\r?\n/).includes("'"+parent.root+"' = \"write\""));
  return Buffer.from(template.replace(parent.root,()=>root));
}

export async function prepareFolder(parent,setup,{io=fs,inspect=inspectWindows}={}){
  const root=taskPath(parent,setup.folder);
  desktopThreadUrl(setup.task);
  requireValid(typeof setup.title==='string' && setup.title.trim() && setup.title.length<=203 &&
    !/[\x00-\x1f]/.test(setup.title) && typeof setup.instructions==='string' &&
    setup.instructions.startsWith('<!-- WebObsidian project rules -->\n') &&
    Buffer.byteLength(setup.instructions)<=32000 && !setup.instructions.includes('\0'));
  const config=path.join(root,'.codex','config.toml');
  const bytes=profileFor(parent,root,await io.readFile(path.join(parent.root,'.codex','config.toml')));
  const projectHash=hash(bytes);
  const before=await inspect(root,true,parent.trustAreas);
  requireValid(before.windows==='clean' && matchesUserConfig(parent,before));
  try{
    await io.mkdir(path.dirname(config));
    requireValid(key(await io.realpath(path.dirname(config)))===key(path.dirname(config)));
    await io.writeFile(config,bytes,{flag:'wx'});
    await io.writeFile(path.join(root,'AGENTS.md'),setup.instructions,{flag:'wx'});
  }catch(error){
    if(['EEXIST','ENOTDIR','EPERM','EACCES'].includes(error.code))throw new Review('filesystem');
    throw error;
  }
  const after=await inspect(root,false,parent.trustAreas);
  requireValid(after.projectHash===projectHash && matchesUserConfig(parent,after));
  return {root,projectHash,taskId:setup.folder,folderKey:setup.task};
}

// Only an explicitly listed network parent can define the project boundary.
// Disjoint descendants are Desktop grouping hints, never workspace grants.
const under=(child,parent)=>key(child).startsWith(key(parent)+'\\');
const validNetwork=p=>/^\\\\[^\\.?\s][^\\]*\\[^\\]+\\[^\\]/.test(p) &&
  path.normalize(p)===p && allowedName(p.slice(2).replaceAll('\\','/'));
const pathsHash=paths=>hash(JSON.stringify(paths.map(key).sort()));
function grouping(roots){
  if(!Array.isArray(roots) || !roots.length || roots.some(r=>typeof r?.path!=='string'))return;
  const paths=roots.map(r=>r.path);
  if(new Set(paths.map(key)).size!==paths.length)return;
  const network=paths.filter(p=>p.startsWith('\\\\')).sort((a,b)=>a.length-b.length);
  const local=paths.filter(p=>!p.startsWith('\\\\'));
  if(!network.length || !network.every(validNetwork) || local.some(p=>
    !/^[a-z]:\\/i.test(p) || !allowedName(p.slice(3).replaceAll('\\','/')) || path.normalize(p)!==p))return;
  const [root,...tasks]=network;
  const registered=new Set(tasks.map(key));
  for(const task of tasks){
    if(!under(task,root))return;
    for(let p=path.dirname(task);p.length>root.length;p=path.dirname(p)){
      if(registered.has(key(p)))return;
    }
  }
  // Keep old single-root and mixed-project references stable as HRs come
  // and go. Compare the *full* current set between Desktop and its server.
  return {root,tasks,rootsHash:pathsHash(paths),
    projectRootsHash:local.length?pathsHash([root,...local]):undefined};
}

export function checkProject(project,root,id,projectRootsHash,task){
  const group=grouping(project?.roots);
  requireValid(typeof id==='string' && id.length>0 && project?.id===id && group &&
    key(group.root)===key(root) && group.projectRootsHash===projectRootsHash);
  if(task!==undefined)requireValid(validNetwork(task) && under(task,root) &&
    !group.tasks.some(other=>under(task,other) || under(other,task)));
  return {exact:!!task && group.tasks.some(other=>key(other)===key(task)),rootsHash:group.rootsHash};
}

// Only publish labels for user-created projects in the approved NAS areas.
// Neither the native ID nor a Windows path can be supplied by the site.
export function projectChoices(parent,projects){
  const vault=vaultPath(parent);
  return projects.flatMap(p=>{
    const group=grouping(p.roots);
    if(p.metadata?.webobsidianTask || !group ||
       !p.id || typeof p.name!=='string' || !p.name.trim() || p.name.length>100 ||
       /[\x00-\x1f\x7f]/.test(p.name))return [];
    const {root,projectRootsHash}=group;
    const folder=path.relative(vault,root).replaceAll('\\','/');
    if(!allowedName(folder) || key(path.join(vault,folder))!==key(root) ||
       !parent.taskRoots?.some(prefix=>allowedName(prefix) && (folder===prefix || folder.startsWith(prefix+'/'))))return [];
    const name=p.name.trim();
    const ref=hash(JSON.stringify(projectRootsHash?[p.id,folder,name,projectRootsHash]:[p.id,folder,name]));
    return [{choice:{ref,name,folder},binding:{desktopProject:p.id,projectRoot:root,projectRef:ref,projectRootsHash}}];
  });
}

export function selectProject(parent,projects,setup){
  const root=taskPath(parent,setup.folder);
  const match=projectChoices(parent,projects).find(p=>p.choice.ref===setup.desktop);
  requireValid(match);
  const {desktopProject,projectRoot,projectRootsHash}=match.binding;
  checkProject(projects.find(p=>p.id===desktopProject),projectRoot,desktopProject,projectRootsHash,root);
  return match.binding;
}

export function chatTitle(target,name){
  const tag=target.taskName || (target.desktopProject?target.taskId.split('/').at(-1):'');
  const short=tag.length>44?tag.slice(0,43)+'…':tag;
  return ('WebObsidian · '+(short?short+' · ':'')+name).slice(0,100).trimEnd();
}
