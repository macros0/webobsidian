import type {CanvasData,CanvasEdge,CanvasNode,CanvasSide} from './canvas';

export type SlideStep = {node:string;edge?:string};
export type SlideHistory = SlideStep[];
export type SlideAction = 'next'|'previous'|{edge:string}|{side:CanvasSide};

export function slideChoices(data:CanvasData,current:string) {
  const nodes=new Set(data.nodes.map(n=>n.id));
  return data.edges.filter(edge=>edge.fromNode===current && nodes.has(edge.toNode))
    .sort((a,b)=>Number(!a.label)-Number(!b.label) || (a.label??'').localeCompare(b.label??''));
}

export function stepSlide(data:CanvasData,history:SlideHistory,action:SlideAction):SlideHistory {
  if(action==='previous') return history.length>1?history.slice(0,-1):history;
  const current=history.at(-1);
  if(!current) return history;
  const choices=slideChoices(data,current.node);
  const used=new Set(history.map(step=>step.edge));
  const next=(edges:CanvasEdge[])=>edges.find(e=>!used.has(e.id))??edges.at(-1);
  let edge:CanvasEdge|undefined;
  if(action==='next')edge=next(choices);
  else if('edge' in action)edge=choices.find(e=>e.id===action.edge);
  else {
    edge=next(choices.filter(e=>e.fromSide===action.side));
    if(!edge) {
      const reverse=next(data.edges.filter(e=>e.toNode===current.node && e.toEnd!=='none' &&
        e.toSide===action.side && data.nodes.some(n=>n.id===e.fromNode)));
      if(reverse)return [...history,{node:reverse.fromNode,edge:reverse.id}];
      edge=next(choices);
    }
  }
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
