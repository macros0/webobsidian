import {useState} from 'react';
import {t} from '../lib/i18n/runtime';
import {type CanvasSettings} from '../lib/canvasSettings';
import {importAppearance,mergeAppearance,normalizeStyle,styleId,type CanvasStyle,type StyleTarget} from '../lib/canvasAppearance';

type Props={settings:CanvasSettings;update:(patch:Partial<CanvasSettings>)=>void};
const label=(key:string)=>t('canvas.'+key);
const blank:CanvasStyle={target:'node',key:'',value:'',label:'',light:'#3565a4',dark:'#77b5ff',width:3};

function StyleEditor({settings,update}:Props) {
  const [draft,setDraft]=useState<CanvasStyle>();
  const [editing,setEditing]=useState('');
  const [error,setError]=useState(false);
  const edit=(style:CanvasStyle=blank)=>{
    setDraft({...blank,...style});
    setEditing(style===blank?'':styleId(style));
    setError(false);
  };
  const save=()=>{
    const style=normalizeStyle(draft);
    if(!style||!style.width||settings.customStyles.some(s=>styleId(s)!==editing && styleId(s)===styleId(style))) {
      setError(true);
      return;
    }
    const styles=settings.customStyles.filter(s=>styleId(s)!==editing);
    update({customStyles:[...styles,style]});
    setDraft(undefined);
  };
  return <section className="canvas-custom-styles">
    <header>{label('customStyles')}<button type="button" onClick={()=>edit()}>{label('newStyle')}</button></header>
    {settings.customStyles.map(style=><div key={styleId(style)} className="canvas-template">
      <button type="button" title={style.key+' = '+style.value} onClick={()=>edit(style)}>
        {label(style.target==='node'?'cardStyle':'edgeStyle')} · {style.label}{style.boardClass?' · '+style.boardClass:''}
      </button>
      <button type="button" aria-label={t('webobsidian.remove-e96390')} onClick={()=>{
        update({customStyles:settings.customStyles.filter(s=>styleId(s)!==styleId(style))});
        if(editing===styleId(style))setDraft(undefined);
      }}>×</button>
    </div>)}
    {draft && <div className="canvas-style-editor">
      <label>{label('type')}
        <select value={draft.target} onChange={e=>setDraft({...draft,target:e.target.value as StyleTarget})}>
          <option value="node">{label('cardStyle')}</option><option value="edge">{label('edgeStyle')}</option>
        </select>
      </label>
      {(['label','key','value','boardClass'] as const).map(field=><label key={field}>{label(field==='label'?'styleName':field)}
        <input value={draft[field]??''} maxLength={64} placeholder={field==='boardClass'?label('allBoards'):''}
          onChange={e=>{setDraft({...draft,[field]:e.target.value});setError(false);}}/>
      </label>)}
      {(['light','dark'] as const).map(theme=><label key={theme}>{label(theme==='light'?'exportLight':'exportDark')}
        <input type="color" value={draft[theme]??blank[theme]} onChange={e=>setDraft({...draft,[theme]:e.target.value})}/>
      </label>)}
      <label>{label('strokeWidth')}
        <input type="number" min={1} max={8} step={1} value={draft.width??3} onChange={e=>setDraft({...draft,width:e.target.valueAsNumber})}/>
      </label>
      {error && <span role="alert">{label('invalidStyle')}</span>}
      <div className="canvas-template">
        <button type="button" onClick={()=>setDraft(undefined)}>{label('close')}</button>
        <button type="button" onClick={save}>{label('save')}</button>
      </div>
    </div>}
  </section>;
}

function PaletteEditor({settings,update}:Props) {
  const [name,setName]=useState('');
  const {colors,palettes,palette}=settings;
  const create=()=>{
    const title=name.trim();
    if(!title||palettes.some(p=>p.name===title))return;
    const defaults=palettes.length?palettes:[{name:label('defaultPalette'),colors}];
    update({palette:title,palettes:[...defaults,{name:title,colors}]});
    setName('');
  };
  const remove=()=>{
    const rest=palettes.filter(p=>p.name!==palette);
    update({palettes:rest,palette:rest[0]?.name??'',colors:rest[0]?.colors??colors});
  };
  const setColor=(index:number,value:string)=>update({colors:colors.map((c,i)=>i===index?value:c)});
  const next=colors.indexOf('');
  return <section className="canvas-palettes">
    <header>{label('colors')}
      <button type="button" disabled={colors.length>=250 && next<0} title={label('addColor')} onClick={()=>{
        if(next>=0)setColor(next,'#549ace');
        else update({colors:[...colors,'#549ace']});
      }}>+</button>
    </header>
    {palettes.length>0 && <div className="canvas-template">
      <select aria-label={label('palette')} value={palette} onChange={e=>{
        const item=palettes.find(p=>p.name===e.target.value);
        if(item)update({palette:item.name,colors:item.colors});
      }}>{palettes.map(p=><option key={p.name} value={p.name}>{p.name}</option>)}</select>
      <button type="button" disabled={palettes.length<2} onClick={remove} title={label('removePalette')}>×</button>
    </div>}
    <div className="canvas-template">
      <input placeholder={label('paletteName')} value={name} maxLength={60} onChange={e=>setName(e.target.value)}/>
      <button type="button" disabled={!name.trim()||palettes.some(p=>p.name===name.trim())||!palettes.length&&name.trim()===label('defaultPalette')}
        onClick={create}>{label('copyPalette')}</button>
    </div>
    {colors.map((color,i)=>color && <div key={i} className="canvas-template">
      <label>{i+7}<input type="color" value={color} aria-label={label('colors')+' '+(i+7)} onChange={e=>setColor(i,e.target.value)}/></label>
      <code>{color}</code>
      <button type="button" title={t('webobsidian.remove-e96390')} onClick={()=>setColor(i,'')}>×</button>
    </div>)}
  </section>;
}

function ImportPanel({settings,update}:Props) {
  const [preview,setPreview]=useState<ReturnType<typeof importAppearance>>();
  const [error,setError]=useState(false);
  const read=async(file:File)=>{
    setPreview(undefined);
    setError(false);
    try {
      if(file.size>2*1024*1024)throw Error('size');
      setPreview(importAppearance(await file.text(),/\.css$/i.test(file.name)));
    } catch {setError(true);}
  };
  return <section className="canvas-import">
    <label>{label('importAppearance')}
      <input type="file" accept=".json,.css" onChange={e=>{
        const file=e.target.files?.[0];
        e.target.value='';
        if(file)void read(file);
      }}/>
    </label>
    {error && <span role="alert">{label('invalidImport')}</span>}
    {preview && <div className="canvas-import-preview">
      {Object.entries(preview.colors).map(([id,color])=><div key={id} className="canvas-template">
        <span>{id}</span><span>{settings.colors[Number(id)-7]||'—'} → {color}</span>
        <i style={{background:color}}/>
      </div>)}
      {preview.styles.map((style,i)=><div key={i}>{style.label} · {style.key} = {style.value}</div>)}
      {preview.templates.map((template,i)=><div key={i}>{label('template')} · {template.name}{template.color?' · '+template.color:''}</div>)}
      <div className="canvas-template">
        <button type="button" onClick={()=>setPreview(undefined)}>{label('close')}</button>
        <button type="button" onClick={()=>{update(mergeAppearance(settings,preview));setPreview(undefined);}}>{label('applyImport')}</button>
      </div>
    </div>}
  </section>;
}

export function CanvasAppearancePanel(props:Props) {
  return <>
    <PaletteEditor {...props}/>
    <StyleEditor {...props}/>
    <ImportPanel {...props}/>
  </>;
}
