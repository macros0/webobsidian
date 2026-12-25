import {useState} from 'react';
import {t} from '../lib/i18n/runtime';

type Properties = Record<string,unknown>;
type Row = {key:string;value:string;type:string};

function rowsOf(properties:Properties):Row[] {
  return Object.entries(properties).map(([key,value])=>{
    const type=Array.isArray(value)?'list':typeof value==='string'?'text':
      typeof value==='boolean'?'boolean':typeof value==='number'?'number':'json';
    return {key,type,value:type==='text'?String(value):JSON.stringify(value)};
  });
}

function parseRows(rows:Row[]) {
  const values:Properties=Object.create(null);
  for(const row of rows) {
    const key=row.key.trim();
    if(!key || Object.hasOwn(values,key) || ['__proto__','prototype','constructor'].includes(key)) throw Error();
    const value=row.type==='text'?row.value:JSON.parse(row.value);
    if(typeof value==='number' && Number.isInteger(value) && !Number.isSafeInteger(value)) throw Error();
    if(row.type==='list' && !Array.isArray(value) || row.type==='number' && !Number.isFinite(value) ||
       row.type==='boolean' && typeof value!=='boolean') throw Error();
    values[key]=value;
  }
  return values;
}

export function CanvasProperties({properties,save,close,readonly}:{
  properties:Properties; save:(values:Properties)=>void; close:()=>void; readonly:boolean;
}) {
  const [rows,setRows]=useState(()=>rowsOf(properties));
  const [error,setError]=useState(false);
  const change=(index:number,patch:Partial<Row>)=>{
    setError(false);
    setRows(rows.map((row,i)=>index===i?{...row,...patch}:row));
  };
  return <form className="canvas-properties" onPointerDown={e=>e.stopPropagation()}
    onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();close();}}}
    onSubmit={e=>{
      e.preventDefault();
      if(readonly)return;
      try{save(parseRows(rows));close();}catch{setError(true);}
    }}>
    <header>{t('canvas.properties')}<button type="button" title={t('canvas.close')} onClick={close}>×</button></header>
    <fieldset disabled={readonly}>
      {!readonly && <div className="canvas-property-actions">
        {['tags','aliases','cssclasses'].filter(key=>!rows.some(row=>row.key===key)).map(key=>
          <button type="button" key={key} onClick={()=>setRows([...rows,{key,type:'list',value:'[]'}])}>
            {t('canvas.'+key)}
          </button>)}
      </div>}
      {rows.map((row,i)=><div key={i} className="canvas-property">
        <input aria-label={t('canvas.key')} placeholder={t('canvas.key')} value={row.key} onChange={e=>change(i,{key:e.target.value})}/>
        <select aria-label={t('canvas.type')} value={row.type} onChange={e=>change(i,{type:e.target.value,value:e.target.value==='list'?'[]':e.target.value==='boolean'?'false':e.target.value==='number'?'0':''})}>
          {['text','number','boolean','list','json'].map(type=><option key={type} value={type}>{t('canvas.'+type)}</option>)}
        </select>
        <button type="button" title={t('webobsidian.remove-e96390')} onClick={()=>setRows(rows.filter((_,j)=>j!==i))}>×</button>
        {row.type==='boolean'?<input type="checkbox" aria-label={t('canvas.value')} checked={row.value==='true'} onChange={e=>change(i,{value:String(e.target.checked)})}/>:
          <input aria-label={t('canvas.value')} value={row.value} placeholder={row.type==='list'?'["…"]':t('canvas.value')} onChange={e=>change(i,{value:e.target.value})}/>}
      </div>)}
      {!readonly && <div className="canvas-property-actions">
        <button type="button" onClick={()=>setRows([...rows,{key:'',value:'',type:'text'}])}>{t('canvas.addProperty')}</button>
        <button type="submit">{t('canvas.save')}</button>
      </div>}
    </fieldset>
    {error && <span role="alert">{t('canvas.invalidProperty')}</span>}
  </form>;
}
