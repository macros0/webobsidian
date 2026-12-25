import type {CanvasData, CanvasEdge, FileNode} from './canvas';
import type {CanvasLinks} from './api';
import {edgeAnchors} from '../../../server/src/services/canvasGeometry';

export function linkedNotes(links:CanvasLinks[],direction:'pullIncoming'|'pullOutgoing',board:string) {
  const paths=new Set<string>();
  for(const entry of links) {
    const sources=direction==='pullIncoming'?entry.incoming:entry.outgoing;
    for(const ref of sources) {
      if(ref.path && ref.path!==board && /\.(md|markdown)$/i.test(ref.path)) paths.add(ref.path);
    }
  }
  return [...paths];
}

export function autoEdges(data:CanvasData,links:CanvasLinks[]) {
  const files=data.nodes.filter((n):n is FileNode=>n.type==='file');
  const targets=new Map(links.map(entry=>[entry.path,new Set(entry.autoTargets)]));
  const desired=new Map<string,CanvasEdge>();
  const byPath=new Map<string,FileNode[]>();
  for(const node of files) {
    const group=byPath.get(node.file)??[];
    group.push(node);
    byPath.set(node.file,group);
  }
  for(const source of files) {
    for(const target of targets.get(source.file)??[]) {
      for(const dest of byPath.get(target)??[]) {
        if(source===dest) continue;
        const id='afe'+source.id+dest.id;
        const {fromSide,toSide}=edgeAnchors({fromFloating:true,toFloating:true},source,dest);
        desired.set(id,{id,fromNode:source.id,toNode:dest.id,fromSide,toSide,fromFloating:true,toFloating:true});
      }
    }
  }
  const sources=new Set(files.filter(node=>targets.has(node.file)).map(n=>n.id));
  const retained=data.edges.filter(edge=>!sources.has(edge.fromNode) ||
    edge.id!=='afe'+edge.fromNode+edge.toNode || desired.has(edge.id));
  const ids=new Set(retained.map(edge=>edge.id));
  const pairs=new Set(retained.map(edge=>edge.fromNode+'\0'+edge.toNode));
  for(const edge of desired.values()) {
    if(!ids.has(edge.id) && !pairs.has(edge.fromNode+'\0'+edge.toNode)) retained.push(edge);
  }
  return retained;
}
