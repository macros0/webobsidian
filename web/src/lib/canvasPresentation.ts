import type {CanvasData,CanvasEdge,CanvasNode,CanvasSide} from './canvas';

export type SlideStep = {node:string;edge?:string};
export type SlideHistory = SlideStep[];
export type SlideAction = 'next'|'previous'|{edge:string}|{side:CanvasSide};

function rank(edge:CanvasEdge) {
  const value=edge.label?.trim()??'';
  return /^\d+$/.test(value)?Number(value):Infinity;
}

export function slideChoices(data:CanvasData,current:string) {
  const nodes=new Set(data.nodes.map(n=>n.id));
  const choices:CanvasEdge[]=[];
  for(const edge of data.edges) {
    if(edge.fromNode===current && edge.toEnd!=='none' && nodes.has(edge.toNode))choices.push(edge);
    else if(edge.toNode===current && edge.fromEnd==='arrow' && nodes.has(edge.fromNode)) {
      choices.push({...edge,fromNode:current,toNode:edge.fromNode,fromSide:edge.toSide,toSide:edge.fromSide});
    }
  }
  return choices.sort((a,b)=>rank(a)-rank(b) || Number(!a.label)-Number(!b.label) ||
    (a.label??'').localeCompare(b.label??'',undefined,{numeric:true}));
}

export function stepSlide(data:CanvasData,history:SlideHistory,action:SlideAction):SlideHistory {
  if(action==='previous') return history.length>1?history.slice(0,-1):history;
  const current=history.at(-1);
  if(!current) return history;
  const choices=slideChoices(data,current.node);
  const used=new Set(history.map(step=>step.edge));
  const candidates=action==='next'?choices:'side' in action?choices.filter(e=>e.fromSide===action.side):[];
  const edge=typeof action==='object' && 'edge' in action?choices.find(e=>e.id===action.edge):
    candidates.find(e=>!used.has(e.id))??candidates.at(-1);
  return edge?[...history,{node:edge.toNode,edge:edge.id}]:history;
}

export function slideName(node:CanvasNode) {
  if(node.type==='text') return node.text.split('\n')[0].replace(/^#+\s*/,'').slice(0,70);
  if(node.type==='file') return node.file.split('/').pop()??'';
  if(node.type==='link') return node.url;
  return node.label??'';
}

export function startSlide(data:CanvasData,previous?:SlideHistory) {
  const nodes=new Set(data.nodes.map(node=>node.id));
  if(previous?.length && previous.every(step=>nodes.has(step.node)))return previous;
  const start=data.metadata?.startNode;
  return start && nodes.has(start)?[{node:start}]:undefined;
}
