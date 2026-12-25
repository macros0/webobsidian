import {useState} from 'react';
import {t} from '../lib/i18n/runtime';
import {useCanvasSettings, type Template} from '../lib/canvasSettings';
import {type CanvasNode, type CanvasEdge} from '../lib/canvas';
import {alignment, arrows, borders, choice, lines, methods, shapes} from '../../../server/src/services/canvasGeometry';

type Props = {
  nodes:CanvasNode[];
  edges:CanvasEdge[];
  changeNodes:(fn:(node:CanvasNode)=>CanvasNode)=>void;
  changeEdges:(fn:(edge:CanvasEdge)=>CanvasEdge)=>void;
  selectEdges:(direction:'incoming'|'outgoing'|'both')=>void;
};

export function CanvasStyleMenu({nodes,edges,changeNodes,changeEdges,selectEdges}:Props) {
  const {settings,update,failed,ready}=useCanvasSettings();
  const [name,setName]=useState('');
  const node=nodes[0], edge=edges[0];
  const cards=nodes.every(n=>n.type!=='group');
  const text=nodes.length>0 && nodes.every(n=>n.type==='text');
  const label=(key:string)=>t('canvas.'+key);
  function options(field:string,values:string[]) {
    const items=node?nodes:edges;
    const current=items.map(item=>field==='textAlign'?alignment(item):choice(values,item.styleAttributes?.[field]));
    const value=current.every(v=>v===current[0])?current[0]:'';
    return <label>{label(field)}
      <select value={value} onChange={event=>{
        const next=event.target.value;
        if(node) changeNodes(n=>({
          ...n,styleAttributes:{...n.styleAttributes,[field]:next},
          ...(field==='textAlign' && 'textAlign' in n?{textAlign:next}:{}),
        } as CanvasNode));
        else changeEdges(e=>({...e,styleAttributes:{...e.styleAttributes,[field]:next}}));
      }}>
        {!value && <option value="" disabled>—</option>}
        {values.map(v=><option key={v} value={v}>{label(v)}</option>)}
      </select>
    </label>;
  }
  function applyTemplate(template:Template) {
    changeNodes(n=>({
      ...n, color:template.color,
      styleAttributes:{...n.styleAttributes,...template.styleAttributes},
      ...(n.type==='text'?{dynamicHeight:template.dynamicHeight, ...(template.dynamicHeight?{ratio:undefined}:{}), ...('textAlign' in n?{textAlign:alignment(template)}:{})}:{}),
    }));
  }
  function saveTemplate() {
    const template:Template={
      name:name.trim(),color:node.color,dynamicHeight:node.dynamicHeight,
      styleAttributes:{
        shape:choice(shapes,node.styleAttributes?.shape),
        border:choice(borders,node.styleAttributes?.border),
        textAlign:alignment(node),
      },
    };
    update({templates:[...settings.templates,template]});
    setName('');
  }
  return <div className="canvas-style-panel">
    {node && cards && settings.styles && <>
      {options('shape',shapes)}
      {options('border',borders)}
      {text && options('textAlign',['left','center','right'])}
      {text && <label>{label('dynamicHeight')}<input type="checkbox" checked={nodes.every(n=>n.dynamicHeight)}
        onChange={e=>changeNodes(n=>({...n,dynamicHeight:e.target.checked,...(e.target.checked?{ratio:undefined}:{})}))}/></label>}
      <label>{label('ratio')}<input type="checkbox" checked={nodes.every(n=>!!n.ratio)}
        onChange={e=>changeNodes(n=>({...n,ratio:e.target.checked?n.width/n.height:undefined,...(e.target.checked && n.dynamicHeight?{dynamicHeight:false}:{})}))}/></label>
      {settings.templates.map((template,i)=><div key={i} className="canvas-template">
        <button onClick={()=>applyTemplate(template)}>{template.name}</button>
        <button aria-label={t('webobsidian.remove-e96390')} onClick={()=>update({templates:settings.templates.filter((_,index)=>index!==i)})}>×</button>
      </div>)}
      {nodes.length===1 && <div className="canvas-template">
        <input placeholder={label('template')} value={name} maxLength={60} onChange={e=>setName(e.target.value)}/>
        <button disabled={!ready || !name.trim() || settings.templates.some(v=>v.name===name.trim())} onClick={saveTemplate}>{label('save')}</button>
      </div>}
    </>}
    {edge && settings.connections && <>
      {options('path',lines)}
      {options('arrow',arrows)}
      {options('pathfindingMethod',methods)}
      {(['fromFloating','toFloating'] as const).map(field=><label key={field}>{label(field)}
        <input type="checkbox" checked={edges.every(e=>e[field])} onChange={event=>changeEdges(e=>({...e,[field]:event.target.checked}))}/>
      </label>)}
      <button onClick={()=>changeEdges(e=>({...e,fromNode:e.toNode,toNode:e.fromNode,
        fromSide:e.toSide,toSide:e.fromSide,fromFloating:e.toFloating,toFloating:e.fromFloating,
      }))}>{label('reverse')}</button>
    </>}
    {node && settings.connections && (['incoming','outgoing','both'] as const).map(direction=>
      <button key={direction} onClick={()=>selectEdges(direction)}>{label(direction)}</button>)}
    {failed && <span role="alert">{label('storage')}</span>}
  </div>;
}

export function CanvasPreferences() {
  const {settings,update,ready,failed}=useCanvasSettings();
  return <div className="canvas-preferences">
    <h2>Canvas</h2>
    {failed && <span role="alert">{t('canvas.storage')}</span>}
    <fieldset disabled={!ready}>
      {(['styles','connections','groupTools','focusTools','portals','pdfPages','presentations','directionalSlides','fullscreen','imageExport','autoLinks','dynamicHeight','snap'] as const).map(key=><label key={key}>
        {t('canvas.'+key)}<input type="checkbox" checked={settings[key]} onChange={e=>update({[key]:e.target.checked})}/>
      </label>)}
      {(['textWidth','textHeight','fileWidth','fileHeight','grid'] as const).map(key=><label key={key}>
        {t('canvas.'+key)}<input type="number" key={settings[key]} defaultValue={settings[key]} min={key==='grid'?4:60} max={4000}
          onBlur={e=>{
            if(e.target.validity.valid && e.target.value) update({[key]:e.target.valueAsNumber});
            else e.target.value=String(settings[key]);
          }}/>
      </label>)}
      <label>{t('canvas.detailZoom')}
        <input type="number" key={settings.detailZoom} defaultValue={settings.detailZoom} min={0} max={100}
          onBlur={e=>{
            if(e.target.validity.valid && e.target.value) update({detailZoom:e.target.valueAsNumber});
            else e.target.value=String(settings.detailZoom);
          }}/>
      </label>
      <label>{t('canvas.colors')}<button onClick={()=>update({colors:[...settings.colors,'#549ace']})}>+</button></label>
      {settings.colors.map((color,i)=><div key={i} className="canvas-template">
        <input type="color" value={color} aria-label={t('canvas.colors')} onChange={e=>update({colors:settings.colors.map((c,j)=>i===j?e.target.value:c)})}/>
        <button onClick={()=>update({colors:settings.colors.filter((_,j)=>i!==j)})}>×</button>
      </div>)}
    </fieldset>
  </div>;
}
