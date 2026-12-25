import path from 'node:path';
import { listMarkdownFiles, readFileText } from './vault.js';
import { linkKey } from './markdown.js';

import {indexDocument,type IndexedDocument,type CanvasMetadata} from './canvasIndex.js';
import {resolveReference} from './fileReferences.js';

type LinkEntry = {links:string[];tags:string[];canvas?:CanvasMetadata;autoTargets?:string[]};
export interface LinkState {notes:[string,LinkEntry][]}
let documents=new Map<string,LinkEntry>();
let keys=new Map<string,string>();
let aliases=new Map<string,string>();
let paths:string[]=[];

function rebuildKeys() {
  keys=new Map();
  aliases=new Map();
  paths=[...documents.keys()].sort((a,b)=>a.split('/').length-b.split('/').length||a.localeCompare(b));
  for(const rel of paths) {
    const key=linkKey(rel);
    const base=path.posix.basename(key);
    if(!keys.has(base)) keys.set(base,rel);
    keys.set(key,rel);
    for(const alias of documents.get(rel)?.canvas?.aliases??[]) {
      const name=linkKey(alias);
      if(!aliases.has(name)) aliases.set(name,rel);
    }
  }
}

export function applyPublishedLink(rel:string,note?:IndexedDocument):void {
  const previous=documents.get(rel);
  if(note) documents.set(rel,{links:note.links,tags:note.tags,canvas:note.canvas,autoTargets:note.autoTargets});
  else documents.delete(rel);
  if(!!previous!==!!note || JSON.stringify(previous?.canvas?.aliases)!==JSON.stringify(note?.canvas?.aliases)) rebuildKeys();
}

export function publishLinkState(state:LinkState):void {
  documents=new Map(state.notes);
  rebuildKeys();
}

export async function buildLinkGraph():Promise<void> {
  const notes:LinkState['notes']=[];
  for(const rel of await listMarkdownFiles(true)) {
    try {
      const {links,tags,canvas,autoTargets}=indexDocument(rel,await readFileText(rel));
      notes.push([rel,{links,tags,canvas,autoTargets}]);
    }
    catch {notes.push([rel,{links:[],tags:[]}]);}
  }
  publishLinkState({notes});
}

export async function updateLinkGraphForFile(rel:string,removed=false):Promise<void> {
  if(rel.split('/').some(seg=>seg.startsWith('.'))) return;
  if(removed) return applyPublishedLink(rel);
  try {applyPublishedLink(rel,indexDocument(rel,await readFileText(rel)));}
  catch {applyPublishedLink(rel);}
}

/** Resolve a wikilink target key to a known graph key.
 *
 *  Obsidian-style resolution: a link written with a folder prefix that is not
 *  vault-relative (e.g. `contenedores/duckdns` inside a note under `homelab/`)
 *  must still resolve to the note by basename. Try the exact (path) key first
 *  so `Server kike/Red` and `Motoledo/Red` keep resolving independently, then
 *  fall back to the basename key.
 */
function lookupLinkKey(target: string): string | undefined {
  const exact = linkKey(target);
  if (keys.has(exact)) return exact;
  if (target.includes("/")) {
    const base = exact.split("/").pop();
    if (base && keys.has(base)) return base;
  }
  return undefined;
}

export function resolveLink(target: string): string | undefined {
  const k = lookupLinkKey(target);
  return k ? keys.get(k) : aliases.get(linkKey(target));
}

export function resolveCanvasAlias(target:string) {
  return aliases.get(linkKey(target.split('#')[0]));
}

function references(source:string) {
  const entry=documents.get(source);
  if(!entry) return [];
  if(!entry.canvas) return entry.links.map(target=>({target,path:resolveLink(target),nodeId:undefined}));
  return entry.canvas.references.map(ref=>{
    const target=ref.kind==='canvas'?ref.target:ref.target.split('#')[0];
    const resolved=ref.kind==='canvas' ? (documents.has(target)?target:undefined) :
      resolveReference(ref.target,source,paths,ref.kind)??resolveCanvasAlias(target);
    return {target:ref.target,path:resolved,nodeId:ref.nodeId};
  });
}

export function outgoingFor(source:string) {
  return references(source);
}

export function canvasEdgesFor(source:string) {
  const targets=documents.get(source)?.autoTargets??[];
  return targets.map(target=>resolveReference(target,source,paths,'wiki')??resolveCanvasAlias(target)).filter((v):v is string=>!!v);
}

/** Notes that link *to* the given vault-relative path. */
export function backlinksFor(rel: string): string[] {
  return [...new Set(backlinkDetails(rel).map(item=>item.path))].sort();
}

export function backlinkDetails(rel:string) {
  return backlinksForPaths([rel]).get(rel)??[];
}

export function backlinksForPaths(targets:string[]) {
  const result=new Map<string,{path:string;nodeId?:string}[]>(targets.map(path=>[path,[]]));
  const unresolved=new Map<string,string>();
  for(const path of targets) {
    if(!documents.has(path)) {
      unresolved.set(linkKey(path),path);
      unresolved.set(linkKey(path).split('/').pop()!,path);
    }
  }
  for(const source of paths) {
    const seen=new Set<string>();
    for(const ref of references(source)) {
      const target=ref.path??unresolved.get(linkKey(ref.target));
      if(!target || target===source || !result.has(target)) continue;
      const key=target+'\0'+(ref.nodeId??'');
      if(seen.has(key)) continue;
      seen.add(key);
      result.get(target)!.push({path:source,nodeId:ref.nodeId});
    }
  }
  return result;
}

/** node kinds drive client-side filtering (Tags / Attachments / Existing files only). */
export type GraphNodeKind = 'note' | 'attachment' | 'unresolved';

export interface GraphNode {
  id: string;
  label: string;
  kind: GraphNodeKind;
  tags: string[];
}

export interface GraphEdge {
  source: string;
  target: string;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Embed targets ending in one of these are treated as attachment nodes, not notes. */
const ATTACHMENT_RE =
  /\.(png|jpe?g|gif|svg|webp|bmp|ico|avif|pdf|mp4|webm|mov|mkv|mp3|wav|ogg|m4a|flac|zip|docx?|xlsx?|pptx?)$/i;

export function graphData(): GraphData {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const seenNode = new Set<string>();
  const seenEdge = new Set<string>();

  const addNode = (n: GraphNode) => {
    if (seenNode.has(n.id)) return;
    seenNode.add(n.id);
    nodes.push(n);
  };
  const addEdge = (source: string, target: string) => {
    if (source === target) return;
    const k = `${source}\0${target}`;
    if (seenEdge.has(k)) return;
    seenEdge.add(k);
    edges.push({ source, target });
  };

  for (const rel of documents.keys()) {
    addNode({
      id: rel,
      label: path.basename(rel).replace(/\.(md|markdown|canvas)$/i, ''),
      kind: 'note',
      tags: documents.get(rel)?.tags ?? [],
    });
  }

  for (const source of documents.keys()) {
    for (const ref of references(source)) {
      const target=ref.target.split('#')[0];
      const dest=ref.path;
      if (dest) {
        addEdge(source, dest);
      } else if (ATTACHMENT_RE.test(target)) {
        const id = `attachment:${target.toLowerCase()}`;
        addNode({ id, label: path.basename(target), kind: 'attachment', tags: [] });
        addEdge(source, id);
      } else {
        const id = `unresolved:${linkKey(target)}`;
        addNode({ id, label: target, kind: 'unresolved', tags: [] });
        addEdge(source, id);
      }
    }
  }

  return { nodes, edges };
}
