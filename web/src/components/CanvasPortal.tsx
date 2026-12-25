import type {PointerEvent} from 'react';
import {outline,lineStyle,route} from '../../../server/src/services/canvasGeometry';
import {resolveColor,type CanvasSide,type FileNode} from '../lib/canvas';
import {slideName} from '../lib/canvasPresentation';
import {isPortal,type PortalScene} from '../lib/canvasPortals';
import {t} from '../lib/i18n/runtime';

type Props={
  node:FileNode;
  scene:PortalScene;
  open:(file:string,fragment?:string)=>void;
  connect?:(event:PointerEvent,id:string,side:CanvasSide)=>void;
};

export function CanvasPortal({node,scene,open,connect}:Props) {
  const status=scene.status.get(node.id);
  const items=scene.nodes.filter(child=>scene.owners.get(child.id)===node.id);
  const byId=new Map(items.map(item=>[item.id,item]));
  const edges=scene.edges.filter(edge=>byId.has(edge.fromNode)&&byId.has(edge.toNode));
  const color=(value?:string)=>resolveColor(value)??'var(--text-muted)';
  const filename=node.file.split('/').pop();
  return <div className="canvas-portal-body">
    <button className="canvas-portal-title" onPointerDown={e=>e.stopPropagation()} onClick={()=>open(node.file)}
      title={t('canvas.openBoard')}>{filename} ↗</button>
    {status!=='ready' || !items.length ? <span role="status">{t('canvas.portal.'+(status==='ready'?'empty':status??'loading'))}</span> :
      <svg width="100%" height="100%" viewBox={`${node.x} ${node.y} ${node.width} ${node.height}`}>
        {edges.map(edge=>{
          const {d,mid}=route(edge,byId.get(edge.fromNode)!,byId.get(edge.toNode)!,items);
          const {dash,arrow}=lineStyle(edge);
          const id=arrow==='triangle'?'cv-arrow':'cv-'+arrow;
          return <g key={edge.id}>
            <path d={d} fill="none" stroke={color(edge.color)} strokeDasharray={dash}
              markerEnd={edge.toEnd!=='none'?'url(#'+id+')':undefined}
              markerStart={edge.fromEnd==='arrow'?'url(#'+id+')':undefined}/>
            {edge.label && <text x={mid.x} y={mid.y} textAnchor="middle" fill="var(--text-normal)" fontSize={10}>{edge.label}</text>}
          </g>;
        })}
        {items.map(item=>{
          const size=scene.scale.get(item.id)??1;
          const frame=isPortal(item);
          const form=outline(item);
          const caption=frame && scene.status.get(item.id)!=='ready'
            ?t('canvas.portal.'+scene.status.get(item.id)):item.type==='text'?item.text.slice(0,1200):slideName(item);
          const font=Math.min(15*size,item.height*.38);
          const textWidth=Math.max(1,Math.floor(item.width/(font*.57)));
          const wrap=new RegExp('.{1,'+Math.min(textWidth,120)+'}','gu');
          const lines=caption.split('\n').flatMap(line=>line.replace(/^#+\s*/,'').match(wrap)??['']);
          const title=frame||item.type==='group';
          return <g key={item.id} transform={`translate(${item.x} ${item.y})`} data-portal-node={item.id}
            onDoubleClick={e=>{e.stopPropagation();open(node.file,item.id.slice(('acportal||'+node.id+'||').length).split('||')[0]);}}>
            <title>{caption}</title>
            <path d={form.path} fill={title?'none':'var(--background-primary)'} stroke={color(item.color)} strokeDasharray={form.dash}/>
            {item.color && <path d={form.path} fill={color(item.color)} fillOpacity=".08"/>}
            {lines.slice(0,title?1:Math.max(1,Math.floor(item.height/(font*1.35)))).map((line,i)=>
              <text key={i} x={item.width/2} y={title?font*1.25:font*(1.3+i*1.35)} fontSize={font}
                textAnchor="middle" fill="var(--text-normal)">{line}</text>)}
            {connect && !frame && <circle className="canvas-portal-port" cx={item.width} cy={item.height/2} r={5}
              onPointerDown={e=>connect(e,item.id,'right')}/>}
          </g>;
        })}
      </svg>}
  </div>;
}
