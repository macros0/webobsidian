import path from 'node:path';
import {parseFileReferences} from './fileReferences.js';
import {parseNote,type ParsedNote} from './markdown.js';

export interface CanvasReference {
  target:string;
  nodeId?:string;
  kind:'wiki'|'markdown'|'canvas';
}

export type CanvasMetadata = {
  aliases:string[];
  references:CanvasReference[];
};

export type IndexedDocument = ParsedNote & {
  canvas?:CanvasMetadata;
  autoTargets?:string[];
  cards?:{id:string;start:number;end:number}[];
};

function strings(value:unknown):string[] {
  return (Array.isArray(value)?value:[value]).filter((v):v is string=>typeof v==='string').map(v=>v.trim()).filter(Boolean);
}

export function propertyLinks(value:unknown):string[] {
  return strings(value).flatMap(text=>[...text.matchAll(/\[\[([^\]|#]+)(?:[^\]]*)\]\]/g)].map(m=>m[1].trim()));
}

export function indexDocument(rel:string,raw:string):IndexedDocument {
  if(!/\.canvas$/i.test(rel)) {
    const note=parseNote(rel,raw);
    const autoTargets=propertyLinks(note.frontmatter['canvas-edges']);
    return autoTargets.length?{...note,autoTargets}:note;
  }
  let doc;
  try {doc=JSON.parse(raw.replace(/^\uFEFF/,''));} catch {doc={};}
  const properties=doc?.metadata?.frontmatter;
  const frontmatter=properties && typeof properties==='object' && !Array.isArray(properties)?properties:{};
  const aliases=strings(frontmatter.aliases);
  const tags=new Set(strings(frontmatter.tags).flatMap(tag=>tag.split(/[,\s]+/)).map(tag=>tag.replace(/^#/,'')).filter(Boolean));
  const references:CanvasReference[]=[];
  const headings:string[]=[];
  const cards:NonNullable<IndexedDocument['cards']>=[];
  const fields=Object.entries(frontmatter).map(([key,value])=>{
    for(const target of propertyLinks(value)) references.push({kind:'wiki',target});
    return key+' '+strings(value).join(' ')+(typeof value==='number'||typeof value==='boolean'?' '+value:'');
  });
  let body=fields.join('\n');
  for(const node of Array.isArray(doc?.nodes)?doc.nodes:[]) {
    if(typeof node?.id!=='string') continue;
    const value=node.type==='text'?node.text:node.type==='group'?node.label:node.type==='file'?node.file:node.url;
    if(typeof value!=='string') continue;
    if(node.type==='text') {
      const parsed=parseNote(rel,value);
      parsed.tags.forEach(tag=>tags.add(tag));
      headings.push(...parsed.headings);
      for(const ref of parseFileReferences(value)) {
        if(ref.kind!=='wiki' && ref.kind!=='markdown') continue;
        if(!ref.target || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(ref.target)) continue;
        references.push({kind:ref.kind,target:ref.target,nodeId:node.id});
      }
    } else if(node.type==='file') references.push({kind:'canvas',target:value,nodeId:node.id});
    const start=body.length+1;
    body+='\n'+value;
    cards.push({id:node.id,start,end:body.length});
  }
  for(const edge of Array.isArray(doc?.edges)?doc.edges:[]) {
    if(typeof edge?.label==='string') body+='\n'+edge.label;
  }
  const title=typeof frontmatter.title==='string' && frontmatter.title.trim()?frontmatter.title:path.basename(rel).replace(/\.canvas$/i,'');
  return {title,headings,frontmatter,body,tags:[...tags],cards,
    links:[...new Set(references.map(ref=>ref.kind==='canvas'?ref.target:ref.target.split('#')[0]))],
    canvas:{aliases,references}};
}
