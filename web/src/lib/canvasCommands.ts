import {t} from './i18n/runtime';
import {type CanvasNode, type CanvasData, type CanvasSide, nodesBBox} from './canvas';
import {withMembers} from '../../../server/src/services/canvasGroups';

const directions = ['up','down','left','right'] as const;
type Direction = typeof directions[number];
const actions = ['portal','extract','pinPage','unpinPage','layoutPages','annotate','startPresentation','continuePresentation','endPresentation','previousSlide','nextSlide','addSlide','wrapSlide','setStart','exportImage','exportSelection','properties','copyCard','pullIncoming','pullOutgoing','syncEdges','find','focus','readonly','group','collapse','allEdges','incoming','outgoing','both','swap','flipX','flipY','fit','zoomSelection','style','palette'] as const;
export type CanvasCommand = typeof actions[number] | `${'navigate'|'clone'|'expand'}-${Direction}`;

export function canvasCommands() {
  const commands:CanvasCommand[]=[...actions];
  for(const operation of ['navigate','clone','expand'] as const) {
    for(const direction of directions) commands.push(`${operation}-${direction}`);
  }
  return commands.map(command=>({
    id:'canvas-'+command,
    title:'Canvas · '+t('canvas.'+command),
    run:()=>window.dispatchEvent(new CustomEvent('canvas-command',{detail:command})),
  }));
}

export function neighbor(nodes:CanvasNode[],source:CanvasNode,direction:Direction) {
  const horizontal=direction==='left'||direction==='right';
  const sign=direction==='left'||direction==='up'?-1:1;
  let best:CanvasNode|undefined;
  let distance=Infinity;
  for(const node of nodes) {
    if(node.id===source.id || node.type==='group') continue;
    const dx=node.x+node.width/2-source.x-source.width/2;
    const dy=node.y+node.height/2-source.y-source.height/2;
    const forward=sign*(horizontal?dx:dy);
    if(forward<=0) continue;
    const lateral=Math.abs(horizontal?dy:dx);
    const score=forward+2*lateral;
    if(score<distance) {distance=score;best=node;}
  }
  return best;
}

export function transformSelection(data:CanvasData,selection:Set<string>,command:'swap'|'flipX'|'flipY') {
  const selected=data.nodes.filter(n=>selection.has(n.id));
  if(command==='swap') {
    if(selected.length!==2 || selected.some(n=>n.type==='group')) return;
    const [a,b]=selected;
    const geometry=(node:CanvasNode)=>({x:node.x,y:node.y,width:node.width,height:node.height});
    return {...data,nodes:data.nodes.map(n=>{
      if(n!==a && n!==b) return n;
      const rect=geometry(n===a?b:a);
      return {...n,...rect,...(n.ratio?{ratio:rect.width/rect.height}:{})};
    })};
  }
  const ids=withMembers(data.nodes,selection);
  const bounds=nodesBBox(data.nodes.filter(n=>ids.has(n.id)));
  if(!bounds) return;
  const horizontal=command==='flipX';
  const mirror=(side?:CanvasSide)=>{
    if(horizontal && side==='left') return 'right';
    if(horizontal && side==='right') return 'left';
    if(!horizontal && side==='top') return 'bottom';
    if(!horizontal && side==='bottom') return 'top';
    return side;
  };
  return {...data,
    nodes:data.nodes.map(n=>!ids.has(n.id)?n:horizontal
      ?{...n,x:2*bounds.x+bounds.width-n.x-n.width}
      :{...n,y:2*bounds.y+bounds.height-n.y-n.height}),
    edges:data.edges.map(e=>({...e,
      ...(ids.has(e.fromNode)?{fromSide:mirror(e.fromSide)}:{}),
      ...(ids.has(e.toNode)?{toSide:mirror(e.toSide)}:{}),
    })),
  };
}

export function resizeInDirection(node:CanvasNode,direction:Direction,amount:number) {
  const horizontal=direction==='left'||direction==='right';
  const width=horizontal?node.width+amount:node.ratio?Math.round((node.height+amount)*node.ratio):node.width;
  const height=!horizontal?node.height+amount:node.ratio?Math.round(width/node.ratio):node.height;
  return {...node,width,height,x:direction==='left'?node.x+node.width-width:node.x,
    y:direction==='up'?node.y+node.height-height:node.y};
}
