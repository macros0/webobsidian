export type Side = 'top' | 'right' | 'bottom' | 'left';
export const canvasImage = /\.(png|jpe?g|gif|svg|webp|bmp|ico)$/i;
export const defaultImageSize = {width:300, height:200};

// Obsidian can persist an image before its dimensions are known.
export function imageSizeFallback(node: {type?:unknown; file?:unknown; width:number; height:number}) {
  if (node.type !== 'file' || typeof node.file !== 'string' || !canvasImage.test(node.file) ||
      (node.width !== 0 && node.height !== 0)) return undefined;
  return {
    width: node.width === 0 ? defaultImageSize.width : node.width,
    height: node.height === 0 ? defaultImageSize.height : node.height,
  };
}
type Point = {x:number; y:number};
type Box = Point & {width:number; height:number; styleAttributes?:Record<string,unknown>; type?:string};
type Edge = {
  fromSide?:Side; toSide?:Side; fromFloating?:boolean; toFloating?:boolean;
  styleAttributes?:Record<string,unknown>;
};

export const shapes = ['rectangle','pill','diamond','parallelogram','circle','predefined-process','document','database'];
export const borders = ['solid','dashed','dotted','invisible'];
export const lines = ['solid','long-dashed','short-dashed','dotted'];
export const methods = ['bezier','direct','square','a-star'];
export const arrows = ['triangle','triangle-outline','thin-triangle','halved-triangle','diamond','diamond-outline','circle','circle-outline','blunt'];
export const sides:Side[] = ['top','right','bottom','left'];
export const normal:Record<Side,Point> = {
  top:{x:0,y:-1}, bottom:{x:0,y:1}, left:{x:-1,y:0}, right:{x:1,y:0},
};

export function choice(values:string[], value:unknown) {
  return typeof value === 'string' && values.includes(value) ? value : values[0];
}

export function alignment(node:{styleAttributes?:Record<string,unknown>;textAlign?:string}) {
  const value = node.styleAttributes?.textAlign === undefined ? node.textAlign : node.styleAttributes.textAlign;
  return value === 'center' || value === 'right' ? value : 'left';
}

export function outline(node:Box) {
  const shape = choice(shapes,node.styleAttributes?.shape);
  const border = choice(borders,node.styleAttributes?.border);
  const {width:w,height:h} = node;
  const r = Math.min(w,h)/2;
  const inset = Math.min(w*.2,32);
  const cap = Math.min(h*.15,22);
  let detail = '';
  let path = '';
  switch (shape) {
    case 'diamond': path = `M0 ${h/2} L${w/2} 0 ${w} ${h/2} ${w/2} ${h} Z`; break;
    case 'circle': path = `M0 ${h/2} A${w/2} ${h/2} 0 1 1 ${w} ${h/2} A${w/2} ${h/2} 0 1 1 0 ${h/2} Z`; break;
    case 'parallelogram': path = `M${inset} 0 H${w} L${w-inset} ${h} H0 Z`; break;
    case 'document': path = `M0 0 H${w} V${h-cap} Q${w*.75} ${h-2*cap} ${w/2} ${h-cap} T0 ${h-cap} Z`; break;
    case 'database':
      path = `M0 ${cap} A${w/2} ${cap} 0 0 1 ${w} ${cap} V${h-cap} A${w/2} ${cap} 0 0 1 0 ${h-cap} Z`;
      detail = `M0 ${cap} A${w/2} ${cap} 0 0 0 ${w} ${cap}`;
      break;
    case 'predefined-process':
      detail = `M${inset/2} 0 V${h} M${w-inset/2} 0 V${h}`;
      break;
  }
  if (!path) {
    const radius = shape === 'pill' ? r : Math.min(6,r);
    path = `M${radius} 0 H${w-radius} Q${w} 0 ${w} ${radius} V${h-radius} Q${w} ${h} ${w-radius} ${h} H${radius} Q0 ${h} 0 ${h-radius} V${radius} Q0 0 ${radius} 0 Z`;
  }
  return {shape,border,path,detail,dash:border==='dashed'?'8 5':border==='dotted'?'2 4':undefined};
}

export function anchor(node:Box,side:Side):Point {
  const {x,y,width:w,height:h} = node;
  const shape = node.styleAttributes?.shape;
  const point = {x:x+w/2+normal[side].x*w/2,y:y+h/2+normal[side].y*h/2};
  if (shape === 'parallelogram') point.x -= normal[side].x * Math.min(w*.2,32)/2;
  if (shape === 'document' && side === 'bottom') point.y -= Math.min(h*.15,22);
  return point;
}

export function edgeAnchors(edge:Edge,a:Box,b:Box) {
  const dx = b.x+b.width/2-a.x-a.width/2;
  const dy = b.y+b.height/2-a.y-a.height/2;
  const horizontal = Math.abs(dx)>Math.abs(dy);
  const autoFrom = horizontal ? dx>0?'right':'left' : dy>0?'bottom':'top';
  const autoTo = horizontal ? dx>0?'left':'right' : dy>0?'top':'bottom';
  let fromSide:Side = edge.fromSide && sides.includes(edge.fromSide)?edge.fromSide:autoFrom;
  let toSide:Side = edge.toSide && sides.includes(edge.toSide)?edge.toSide:autoTo;
  // Advanced Canvas chooses each floating side against the opposite endpoint, in order.
  const closest=(node:Box,opposite:Point)=>{
    let best=sides[0],distance=Infinity;
    for(const side of sides) {
      const point=anchor(node,side);
      const length=Math.hypot(point.x-opposite.x,point.y-opposite.y);
      if(length<distance){distance=length;best=side;}
    }
    return best;
  };
  if(edge.fromFloating)fromSide=closest(a,anchor(b,toSide));
  if(edge.toFloating)toSide=closest(b,anchor(a,fromSide));
  return {fromSide,toSide,from:anchor(a,fromSide),to:anchor(b,toSide)};
}

export function lineStyle(edge:Edge) {
  const line = choice(lines,edge.styleAttributes?.path);
  const arrow = choice(arrows,edge.styleAttributes?.arrow);
  const dash = {'long-dashed':'15 7','short-dashed':'6 4',dotted:'2 5'}[line];
  return {dash,arrow};
}

export function marker(arrow:string) {
  const path = {
    'thin-triangle':'M1 1 L11 6 L1 11',
    'halved-triangle':'M1 6 L11 6 L1 1 Z',
    'diamond':'M1 6 L6 1 L11 6 L6 11 Z',
    'circle':'M1 6 A5 5 0 1 0 11 6 A5 5 0 1 0 1 6',
    'blunt':'M11 1 V11',
  }[arrow.replace('-outline','')] ?? 'M1 1 L11 6 L1 11 Z';
  const fill = arrow.endsWith('outline') || arrow==='blunt' || arrow==='thin-triangle' ? 'none' : 'context-stroke';
  return {path,fill};
}

function offset(point:Point,side:Side,distance:number) {
  return {x:point.x+normal[side].x*distance,y:point.y+normal[side].y*distance};
}

function midpoint(points:Point[]) {
  const lengths:number[]=[];
  let total=0;
  for(let i=1;i<points.length;i++){
    const dx=points[i].x-points[i-1].x, dy=points[i].y-points[i-1].y;
    const length=Math.sqrt(dx*dx+dy*dy);
    lengths.push(length);
    total+=length;
  }
  let remaining = total/2;
  for (let i=0;i<lengths.length;i++) {
    const length=lengths[i];
    if (length && remaining<=length) {
      const a=points[i], b=points[i+1], t=remaining/length;
      return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t};
    }
    remaining-=length;
  }
  return points[0];
}

function square(a:Point,b:Point,from:Side,to:Side) {
  const start=offset(a,from,18), end=offset(b,to,18);
  const horizontal=normal[from].x!==0;
  if (horizontal !== (normal[to].x!==0)) {
    // A single bend can double back through a card when a fixed port faces
    // away from the other endpoint. Join the two outward stubs instead.
    const outward = (port:Point,side:Side,other:Point) =>
      (other.x-port.x)*normal[side].x + (other.y-port.y)*normal[side].y;
    const reverse = outward(start,from,end)<0 || outward(end,to,start)<0;
    const corner = horizontal !== reverse ? {x:end.x,y:start.y} : {x:start.x,y:end.y};
    return [a,start,corner,end,b];
  }
  const axis=horizontal?'x':'y';
  const center=(start[axis]+end[axis])/2;
  return [a,start,{...start,[axis]:center},{...end,[axis]:center},end,b];
}

// Coordinate compression puts grid lines just outside obstacles. Bound work for large boards.
function avoid(start:Point,end:Point,boxes:Box[]) {
  const pad=10;
  const obstacles=boxes.filter(box=>box.type!=='group' &&
    box.x < Math.max(start.x,end.x)+300 && box.x+box.width > Math.min(start.x,end.x)-300 &&
    box.y < Math.max(start.y,end.y)+300 && box.y+box.height > Math.min(start.y,end.y)-300);
  if (obstacles.length>45) return;
  const xs=new Set([start.x,end.x]), ys=new Set([start.y,end.y]);
  for (const box of obstacles) {
    xs.add(box.x-pad); xs.add(box.x+box.width+pad);
    ys.add(box.y-pad); ys.add(box.y+box.height+pad);
  }
  const x=[...xs].sort((a,b)=>a-b), y=[...ys].sort((a,b)=>a-b);
  const index=(p:Point)=>y.indexOf(p.y)*x.length+x.indexOf(p.x);
  const point=(i:number)=>({x:x[i%x.length],y:y[Math.floor(i/x.length)]});
  const goal=index(end), origin=index(start);
  const costs=new Map([[origin,0]]), previous=new Map<number,number>();
  const open=new Map([[origin,0]]);
  for(let step=0;open.size && step<1800;step++) {
    let current=origin, best=Infinity;
    for(const [id,score] of open) if(score<best){best=score;current=id;}
    if(current===goal) {
      const result=[end];
      while(current!==origin) {current=previous.get(current)!;result.unshift(point(current));}
      return result;
    }
    open.delete(current);
    const a=point(current);
    for(const id of [current-1,current+1,current-x.length,current+x.length]) {
      if(id<0 || id>=x.length*y.length) continue;
      const b=point(id);
      if(a.x!==b.x && a.y!==b.y) continue;
      const cost=costs.get(current)!+Math.abs(a.x-b.x)+Math.abs(a.y-b.y);
      if(cost>=(costs.get(id)??Infinity)) continue;
      if(obstacles.some(o=>Math.min(a.x,b.x)<o.x+o.width+pad && Math.max(a.x,b.x)>o.x-pad &&
        Math.min(a.y,b.y)<o.y+o.height+pad && Math.max(a.y,b.y)>o.y-pad)) continue;
      costs.set(id,cost);
      previous.set(id,current);
      open.set(id,cost+Math.abs(end.x-b.x)+Math.abs(end.y-b.y));
    }
  }
}

const coefficients=Array.from({length:24},(_,i)=>{
  const t=(i+1)/24, u=1-t;
  return [u*u*u,3*u*u*t,3*u*t*t,t*t*t];
});

function curveMidpoint(a:Point,b:Point,c:Point,d:Point) {
  const points=[a];
  for(const [p,q,r,s] of coefficients) {
    points.push({x:p*a.x+q*b.x+r*c.x+s*d.x,y:p*a.y+q*b.y+r*c.y+s*d.y});
  }
  return midpoint(points);
}

export function route(edge:Edge,a:Box,b:Box,boxes:Box[],preview=false) {
  const anchors=edgeAnchors(edge,a,b);
  const {from,to,fromSide,toSide}=anchors;
  const method=choice(methods,edge.styleAttributes?.pathfindingMethod);
  if(method==='bezier') {
    const handle=Math.max(30,Math.min(Math.hypot(from.x-to.x,from.y-to.y)/2,200));
    const c=offset(from,fromSide,handle), d=offset(to,toSide,handle);
    const mid=curveMidpoint(from,c,d,to);
    return {...anchors,d:`M${from.x} ${from.y} C${c.x} ${c.y} ${d.x} ${d.y} ${to.x} ${to.y}`,mid};
  }
  let points=method==='direct'?[from,to]:square(from,to,fromSide,toSide);
  if(method==='a-star' && !preview) {
    const path=avoid(offset(from,fromSide,18),offset(to,toSide,18),boxes);
    if(path) points=[from,...path,to];
  }
  return {...anchors,d:points.map((p,i)=>`${i?'L':'M'}${p.x} ${p.y}`).join(' '),mid:midpoint(points)};
}
