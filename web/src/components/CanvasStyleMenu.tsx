import {useState} from 'react';
import {CanvasAppearancePanel} from './CanvasAppearancePanel';
import {activeStyles,knownAttributes,styleId} from '../lib/canvasAppearance';
import {t} from '../lib/i18n/runtime';
import {useCanvasSettings, type Template} from '../lib/canvasSettings';
import {type CanvasNode, type CanvasEdge} from '../lib/canvas';
import {alignment, arrows, borders, choice, lines, methods, shapes} from '../../../server/src/services/canvasGeometry';

type Props = {
  classes:string[];
  nodes:CanvasNode[];
  edges:CanvasEdge[];
  changeNodes:(fn:(node:CanvasNode)=>CanvasNode)=>void;
  changeEdges:(fn:(edge:CanvasEdge)=>CanvasEdge)=>void;
  selectEdges:(direction:'incoming'|'outgoing'|'both')=>void;
};

export function CanvasStyleMenu({nodes,edges,changeNodes,changeEdges,selectEdges,classes}:Props) {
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
        const attribute=next===values[0]?null:next;
        if(node) changeNodes(n=>({
          ...n,styleAttributes:{...n.styleAttributes,[field]:attribute},
          ...(field==='textAlign' && 'textAlign' in n?{textAlign:next}:{}),
        } as CanvasNode));
        else changeEdges(e=>({...e,styleAttributes:{...e.styleAttributes,[field]:attribute}}));
      }}>
        {!value && <option value="" disabled>—</option>}
        {values.map(v=><option key={v} value={v}>{label(v)}</option>)}
      </select>
    </label>;
  }
  const target=node?'node':'edge';
  const styles=activeStyles(settings.customStyles,classes,target)
    .filter(style=>!style.nodeTypes||nodes.every(n=>style.nodeTypes!.includes(n.type)));
  const templates=settings.templates.filter(tpl=>(tpl.target??'node')===target && (!tpl.nodeType||nodes.every(n=>n.type===tpl.nodeType)));
  function applyTemplate(template:Template) {
    if(edge) {
      changeEdges(e=>({...e,color:template.color,styleAttributes:{...e.styleAttributes,...template.styleAttributes}}));
      return;
    }
    changeNodes(n=>({
      ...n, color:template.color,
      styleAttributes:{...n.styleAttributes,...template.styleAttributes},
      ...(n.type==='text'?{dynamicHeight:template.dynamicHeight, ...(template.dynamicHeight?{ratio:undefined}:{}), ...('textAlign' in n?{textAlign:alignment(template)}:{})}:{}),
    }));
  }
  function saveTemplate() {
    const item=node??edge;
    const template:Template={
      name:name.trim(),color:item.color,target,styleAttributes:knownAttributes(item,styles),
      ...(node?{dynamicHeight:node.dynamicHeight}:{}),
    };
    update({templates:[...settings.templates,template]});
    setName('');
  }
  function setCustom(key:string,value:string) {
    const updateStyle=(item:CanvasNode|CanvasEdge)=>{
      const attrs={...item.styleAttributes};
      attrs[key]=value||null;
      return attrs;
    };
    if(node)changeNodes(n=>({...n,styleAttributes:updateStyle(n)}));
    else changeEdges(e=>({...e,styleAttributes:updateStyle(e)}));
  }
  return <div className="canvas-style-panel">
    {node && cards && settings.styles && <>
      {text && options('shape',shapes)}
      {options('border',borders)}
      {text && options('textAlign',['left','center','right'])}
      {text && <label>{label('dynamicHeight')}<input type="checkbox" checked={nodes.every(n=>n.dynamicHeight)}
        onChange={e=>changeNodes(n=>({...n,dynamicHeight:e.target.checked,...(e.target.checked?{ratio:undefined}:{})}))}/></label>}
      <label>{label('ratio')}<input type="checkbox" checked={nodes.every(n=>!!n.ratio)}
        onChange={e=>changeNodes(n=>({...n,ratio:e.target.checked?n.width/n.height:undefined,...(e.target.checked && n.dynamicHeight?{dynamicHeight:false}:{})}))}/></label>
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
    {(node?settings.styles:settings.connections) && <>
      {[...new Set(styles.map(style=>style.key))].map(key=>{
        const values=styles.filter(style=>style.key===key);
        const items=node?nodes:edges;
        const current=items[0].styleAttributes?.[key];
        const value=items.every(item=>item.styleAttributes?.[key]===current)&&values.some(s=>s.value===current)?String(current):'';
        return <label key={key}>{key}
          <select aria-label={key} value={value} onChange={event=>setCustom(key,event.target.value)}>
            <option value="">{label('defaultStyle')}</option>
            {values.map(style=><option key={styleId(style)} value={style.value}>{style.label}</option>)}
          </select>
        </label>;
      })}
      {templates.map(template=><div key={template.name} className="canvas-template">
        <button onClick={()=>applyTemplate(template)}>{template.name}</button>
        <button aria-label={t('webobsidian.remove-e96390')} onClick={()=>update({templates:settings.templates.filter(v=>v!==template)})}>×</button>
      </div>)}
      {nodes.length+edges.length===1 && <div className="canvas-template">
        <input placeholder={label('template')} value={name} maxLength={60} onChange={e=>setName(e.target.value)}/>
        <button disabled={!ready || !name.trim() || templates.some(v=>v.name===name.trim())} onClick={saveTemplate}>{label('save')}</button>
      </div>}
    </>}
    {node && settings.connections && (['incoming','outgoing','both'] as const).map(direction=>
      <button key={direction} onClick={()=>selectEdges(direction)}>{label(direction)}</button>)}
    {failed && <span role="alert">{label('storage')}</span>}
  </div>;
}

export function CanvasPreferences() {
  const {settings,scope,update,ready,failed}=useCanvasSettings();
  return <div className="canvas-preferences">
    <h2>Canvas</h2>
    {failed && <span role="alert">{t('canvas.storage')}</span>}
    <fieldset disabled={!ready}>
      {(['styles','connections','groupTools','focusTools','portals','pdfPages','presentations','directionalSlides','directionShortcuts','fullscreen','imageExport','autoLinks','dynamicHeight','snap'] as const).map(key=><label key={key}>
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
      <CanvasAppearancePanel key={scope} settings={settings} update={update}/>
    </fieldset>
  </div>;
}
