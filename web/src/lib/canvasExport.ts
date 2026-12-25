import {api} from './api';
import {gemIcon} from '../components/Icon';
import {isPortal,portalEdges,portalOwner,type PortalScene} from './canvasPortals';
import {acquirePdf,pdfPage} from './canvasPdf';
import {type CanvasData,type CanvasNode,type Rect} from './canvas';
import {activeStyles,appearanceOf,boardClasses,paletteColor,type CanvasStyle} from './canvasAppearance';
import {projectGroups,withMembers} from '../../../server/src/services/canvasGroups';
import {alignment,lineStyle,marker,outline,route} from '../../../server/src/services/canvasGeometry';
import {renderMarkdown} from './markdown';

export type ExportOptions = {
  format:'svg'|'png'; scale:number; transparent:boolean; hideContent:boolean; logo:boolean;
  theme:'light'|'dark'; colors:string[]; customStyles?:CanvasStyle[];
  portals?:PortalScene; scope?:string; pdfPages?:Map<string,number>;
};
export type ExportSelection = {nodes:Set<string>;edges:Set<string>};

export function exportScope(data:CanvasData,selection?:ExportSelection,portals?:PortalScene) {
  const projection=projectGroups(data.nodes,data.edges);
  const nodes=[...projection.nodes],edges=[...projection.edges];
  if(portals) {
    const frames=nodes.filter(isPortal);
    const visible=new Set(frames.map(n=>n.id));
    nodes.push(...portals.nodes.filter(n=>visible.has(portals.owners.get(n.id)!)));
    edges.push(...portals.edges,...frames.flatMap(portalEdges));
  }
  if(!selection) return {nodes,edges};
  const ids=withMembers(projection.nodes,selection.nodes);
  for(const node of nodes)if(ids.has(portalOwner(node.id)??''))ids.add(node.id);
  for(const edge of edges) {
    if(selection.edges.has(edge.id)) {ids.add(edge.fromNode);ids.add(edge.toNode);}
  }
  return {
    nodes:nodes.filter(node=>ids.has(node.id)),
    edges:edges.filter(edge=>selection.edges.has(edge.id)||ids.has(edge.fromNode)&&ids.has(edge.toNode)),
  };
}

const svgNS='http://www.w3.org/2000/svg';
function element<K extends keyof SVGElementTagNameMap>(tag:K,attributes:Record<string,string|number>={}) {
  const result=document.createElementNS(svgNS,tag);
  for(const [key,value] of Object.entries(attributes))result.setAttribute(key,String(value));
  return result;
}

function wrap(text:string,width:number,measure:CanvasRenderingContext2D) {
  const lines:string[]=[];
  for(const paragraph of text.split(/\r?\n/)) {
    let line='';
    for(const word of paragraph.split(/(\s+)/)) {
      if(line && measure.measureText(line+word).width>width) {
        lines.push(line.trimEnd());
        line='';
      }
      if(!line && !word.trim()) continue;
      if(measure.measureText(word).width<=width) {line+=word;continue;}
      for(const char of word) {
        if(line && measure.measureText(line+char).width>width) {lines.push(line);line='';}
        line+=char;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

function addText(parent:SVGElement,text:string,box:Rect,align:string,color:string,measure:CanvasRenderingContext2D) {
  if(!text.trim())return;
  const anchor=align==='center'?'middle':align==='right'?'end':'start';
  const x=box.x+(align==='center'?box.width/2:align==='right'?box.width:0);
  let font=16;
  measure.font=font+'px Arial';
  let lines=wrap(text,Math.max(box.width,8),measure);
  if(lines.length*22>box.height) {
    font=Math.max(5,Math.min(16,Math.floor(box.height/lines.length/1.35)));
    measure.font=font+'px Arial';
    lines=wrap(text,Math.max(box.width,8),measure);
  }
  const height=font*1.35;
  const count=Math.max(1,Math.floor(box.height/height));
  if(lines.length>count) {
    lines=lines.slice(0,count);
    let last=lines[count-1];
    while(last && measure.measureText(last+'…').width>box.width)last=last.slice(0,-1);
    lines[count-1]=last+'…';
  }
  const start=box.y+(box.height-lines.length*height)/2+font;
  const label=element('text',{'font-size':font,'text-anchor':anchor,fill:color});
  lines.forEach((line,i)=>{
    const span=element('tspan',{x,y:start+i*height});
    span.textContent=line;
    label.append(span);
  });
  parent.append(label);
}

async function cardText(node:CanvasNode) {
  if(node.type==='group')return node.label??'';
  if(node.type==='link')return node.url;
  if(node.type==='file' && !/\.(md|markdown)$/i.test(node.file))return node.file.split('/').pop()??'';
  let source=node.type==='text'?node.text:'';
  if(node.type==='file') {
    const result=await api.read(node.file);
    source=typeof result==='string'?result:result.content;
  }
  const html=await renderMarkdown(source,{rawUrl:()=>''});
  const template=document.createElement('template');
  template.innerHTML=html;
  for(const block of template.content.querySelectorAll('p,li,h1,h2,h3,h4,h5,h6,br,pre,blockquote,tr')) {
    block.after(document.createTextNode('\n'));
  }
  return (template.content.textContent??'').trim();
}

async function imageCard(node:CanvasNode,options:ExportOptions) {
  if(node.type!=='file')return;
  if(/\.pdf$/i.test(node.file)) {
    const handle=acquirePdf(node.file,options.scope??'');
    try {
      const pdf=await handle.document;
      const page=await pdf.getPage(options.pdfPages?.get(node.id)??pdfPage(node));
      const base=page.getViewport({scale:1});
      const scale=Math.min(4096/Math.max(base.width,base.height),Math.max(1.5,options.scale*node.width/base.width));
      const viewport=page.getViewport({scale});
      const canvas=document.createElement('canvas');
      canvas.width=Math.ceil(viewport.width);
      canvas.height=Math.ceil(viewport.height);
      await page.render({canvas,viewport}).promise;
      return canvas.toDataURL('image/png');
    } finally {handle.release();}
  }
  if(!/\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(node.file))return;
  const response=await fetch(api.rawUrl(node.file));
  if(!response.ok)throw Error('image');
  const url=URL.createObjectURL(await response.blob());
  try {
    const image=new Image();
    image.src=url;
    await image.decode();
    const scale=Math.min(1,4096/Math.max(image.naturalWidth,image.naturalHeight));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
    canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
    canvas.getContext('2d')!.drawImage(image,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/png');
  } finally {URL.revokeObjectURL(url);}
}

function addArrow(defs:SVGDefsElement,arrow:string,color:string) {
  const id='m'+defs.childElementCount;
  const shape=marker(arrow);
  const mark=element('marker',{id,markerWidth:14,markerHeight:14,refX:11,refY:6,orient:'auto-start-reverse',markerUnits:'userSpaceOnUse'});
  mark.append(element('path',{d:shape.path,fill:shape.fill==='none'?'none':color,stroke:color,'stroke-linejoin':'round'}));
  defs.append(mark);
  return 'url(#'+id+')';
}

export async function exportCanvas(data:CanvasData,options:ExportOptions,selection?:ExportSelection) {
  const {nodes,edges}=exportScope(data,selection,options.portals);
  if(!nodes.length)throw Error('empty');
  const dark=options.theme==='dark';
  const bg=dark?'#202124':'#ffffff',ink=dark?'#f1f3f5':'#202124';
  const line=dark?'#b4b8bf':'#656970';
  const classes=boardClasses(data);
  const nodeStyles=activeStyles(options.customStyles??[],classes,'node');
  const edgeStyles=activeStyles(options.customStyles??[],classes,'edge');
  const color=(value?:string)=>paletteColor(value,options.colors);
  const measure=document.createElement('canvas').getContext('2d')!;
  const svg=element('svg',{'font-family':'Arial, sans-serif'});
  const defs=element('defs'),world=element('g');
  const groups=element('g'),links=element('g'),cards=element('g'),labels=element('g');
  svg.append(defs,world);
  world.append(groups,links,cards,labels);
  const byId=new Map(nodes.map(node=>[node.id,node]));
  const ordered=[...nodes].sort((a,b)=>(a.zIndex??Infinity)-(b.zIndex??Infinity));
  let unavailable=0;
  for(const node of ordered) {
    const {x,y,width,height}=node;
    const group=node.type==='group'||isPortal(node);
    const layer=element('g',{transform:`translate(${x} ${y})`});
    (group?groups:cards).append(layer);
    const form=outline(node);
    const style=appearanceOf(node,nodeStyles,options.theme);
    const tint=style.color??color(node.color);
    const stroke=tint??line;
    if(form.border!=='invisible') {
      const shape=element('path',{d:form.path,fill:group?'none':bg,stroke,'stroke-width':style.width??(tint?3:1.6)});
      if(form.dash)shape.setAttribute('stroke-dasharray',form.dash);
      layer.append(shape);
      if(tint)layer.append(element('path',{d:form.path,fill:stroke,'fill-opacity':.1}));
      if(form.detail)layer.append(element('path',{d:form.detail,fill:'none',stroke,'stroke-width':2}));
    }
    if(options.hideContent)continue;
    try {
      const image=await imageCard(node,options);
      if(image) {
        const clip=element('clipPath',{id:'clip'+defs.childElementCount});
        clip.append(element('path',{d:form.path}));
        defs.append(clip);
        layer.append(element('image',{href:image,width,height,'clip-path':'url(#'+clip.id+')',preserveAspectRatio:'xMidYMid meet'}));
        continue;
      }
      const text=await cardText(node);
      if(group) {
        measure.font='16px Arial';
        const collapsed=node.type==='group' && node.collapsed;
        const box={x:4,y:collapsed||isPortal(node)?0:-26,width:Math.max(width-8,measure.measureText(text).width+2),height:collapsed?height:24};
        addText(layer,text,box,'left',ink,measure);
      } else {
        const inset=form.shape==='diamond'?.25:form.shape==='circle'?.16:.06;
        const margin=Math.max(6,width*inset),vertical=Math.max(6,height*inset);
        addText(layer,text,{x:margin,y:vertical,width:width-2*margin,height:height-2*vertical},alignment(node),ink,measure);
      }
    } catch {unavailable++;}
  }
  for(const edge of edges) {
    const a=byId.get(edge.fromNode),b=byId.get(edge.toNode);
    if(!a||!b)continue;
    const {d,mid}=route(edge,a,b,nodes);
    const style=appearanceOf(edge,edgeStyles,options.theme);
    const stroke=style.color??color(edge.color)??line;
    const path=element('path',{d,fill:'none',stroke,'stroke-width':style.width??2});
    const {dash,arrow}=lineStyle(edge);
    if(dash)path.setAttribute('stroke-dasharray',dash);
    if(edge.fromEnd==='arrow'||edge.toEnd!=='none') {
      const ref=addArrow(defs,arrow,stroke);
      if(edge.fromEnd==='arrow')path.setAttribute('marker-start',ref);
      if(edge.toEnd!=='none')path.setAttribute('marker-end',ref);
    }
    links.append(path);
    if(edge.label && !options.hideContent) {
      const text=element('text',{x:mid.x,y:mid.y+5,'font-size':16,'text-anchor':'middle',fill:ink,stroke:bg,'stroke-width':5,'paint-order':'stroke'});
      text.textContent=edge.label;
      labels.append(text);
    }
  }
  // Measure the actual vector paths and captions, including those outside the node bounds.
  svg.style.cssText='position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none';
  document.body.append(svg);
  let bounds:DOMRect;
  try {bounds=world.getBBox();} finally {svg.remove();svg.removeAttribute('style');}
  const pad=28;
  const left=Math.floor(bounds.x-pad),top=Math.floor(bounds.y-pad);
  const width=Math.max(options.logo?184:0,Math.ceil(bounds.x+bounds.width+pad)-left);
  const height=Math.ceil(bounds.y+bounds.height+pad)-top+(options.logo?32:0);
  if(!Number.isFinite(width+height)||width<=0||height<=0)throw Error('size');
  svg.setAttribute('viewBox',`${left} ${top} ${width} ${height}`);
  svg.setAttribute('width',String(width));
  svg.setAttribute('height',String(height));
  if(!options.transparent)svg.insertBefore(element('rect',{x:left,y:top,width,height,fill:bg}),world);
  if(options.logo) {
    const mark=element('g',{transform:`translate(${left+18} ${top+height-36})`,fill:'none',stroke:ink,'stroke-width':2,'stroke-linejoin':'round'});
    mark.innerHTML=gemIcon;
    svg.append(mark);
    const logo=element('text',{x:left+50,y:top+height-18,'font-size':15,'font-weight':600,fill:ink});
    logo.textContent='WebObsidian';
    svg.append(logo);
  }
  const xml=new XMLSerializer().serializeToString(svg).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'');
  const output=new Blob([xml],{type:'image/svg+xml;charset=utf-8'});
  if(options.format==='svg')return {blob:output,width,height,unavailable};
  const w=Math.ceil(width*options.scale),h=Math.ceil(height*options.scale);
  if(w>16384||h>16384||w*h>64000000)throw Error('size');
  const url=URL.createObjectURL(output);
  try {
    const image=new Image();
    image.src=url;
    await image.decode();
    const canvas=document.createElement('canvas');
    canvas.width=w;canvas.height=h;
    canvas.getContext('2d')!.drawImage(image,0,0,w,h);
    const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/png'));
    if(!blob)throw Error('png');
    return {blob,width:w,height:h,unavailable};
  } finally {URL.revokeObjectURL(url);}
}
