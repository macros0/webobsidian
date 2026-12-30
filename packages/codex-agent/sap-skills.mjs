import path from 'node:path';
import {homedir} from 'node:os';

const supported=new Set(['sap-abap','sap-badi','sap-abapgit','sap-xdp']);

// Never use a skill path from the server, vault, project rules or pasted text.
export function sapInputs(names=[]){
  if(!Array.isArray(names) || names.length>supported.size || new Set(names).size!==names.length ||
      names.some(name=>!supported.has(name)))return null;
  return names.map(name=>({type:'skill',name,path:path.join(homedir(),'.codex','skills',name,'SKILL.md')}));
}

export function skillsAvailable(catalog,root,expected){
  const entry=catalog.data.find(e=>e.cwd.toLowerCase()===root.toLowerCase());
  return !!entry && expected.every(skill=>{
    const candidates=entry.skills.filter(v=>v.enabled && v.name===skill.name);
    return candidates.length===1 && candidates[0].scope==='user' && candidates[0].path===skill.path;
  });
}

// Reconcile the entire input, including the skill names, paths and order.
export function matchesInput(parts,text,skills=[]){
  return parts?.length===1+skills.length && parts[0].type==='text' && parts[0].text===text &&
    skills.every(({name,path},i)=>parts[i+1]?.type==='skill' && parts[i+1].name===name && parts[i+1].path===path);
}
