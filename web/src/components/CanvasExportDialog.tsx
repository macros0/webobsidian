import {useEffect,useRef,useState} from 'react';
import {t} from '../lib/i18n/runtime';
import type {CanvasData} from '../lib/canvas';
import {exportCanvas,type ExportOptions,type ExportSelection} from '../lib/canvasExport';

type Props = {
  data:CanvasData;
  selection:ExportSelection;
  selectedOnly:boolean;
  colors:string[];
  customStyles:ExportOptions['customStyles'];
  portals:ExportOptions['portals'];
  scope:string;
  pdfPages:Map<string,number>;
  path:string;
  close:()=>void;
};

export function CanvasExportDialog({data,selection,selectedOnly,colors,customStyles,portals,scope,pdfPages,path,close}:Props) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [selected,setSelected]=useState(selectedOnly);
  const [options,setOptions]=useState<ExportOptions>(()=>({
    format:'png',scale:1,transparent:false,hideContent:false,logo:false,colors,customStyles,portals,scope,pdfPages,
    theme:document.querySelector('.theme-dark,.theme-ctp-mocha,.theme-ctp-frappe,.theme-ctp-macchiato')?'dark':'light',
  }));
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  useEffect(()=>{
    const element=dialog.current!;
    element.showModal();
    return ()=>element.close();
  },[]);
  const update=(patch:Partial<ExportOptions>)=>{
    setOptions({...options,...patch});
    setMessage('');
  };
  const download=async()=>{
    setBusy(true);
    setMessage('');
    try {
      const result=await exportCanvas(data,options,selected?selection:undefined);
      if(!dialog.current?.open)return;
      const link=document.createElement('a');
      const name=options.hideContent?'canvas':path.split('/').pop()?.replace(/\.canvas$/i,'')||'canvas';
      link.download=name+'.'+options.format;
      link.href=URL.createObjectURL(result.blob);
      link.click();
      window.setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      setMessage([result.width+' × '+result.height, result.unavailable?t('canvas.exportUnavailable'):''].filter(Boolean).join(' · '));
    } catch(error) {
      setMessage(t(error instanceof Error && error.message==='size'?'canvas.exportSize':'canvas.exportFailed'));
    } finally {setBusy(false);}
  };
  return <dialog className="canvas-export" ref={dialog} onCancel={close} onPointerDown={e=>e.stopPropagation()}
    onClick={e=>{if(e.target===dialog.current)close();}}>
    <form onSubmit={e=>{e.preventDefault();if(!busy)void download();}}>
      <header><strong>{t('canvas.exportImage')}</strong>
        <button type="button" aria-label={t('canvas.closeExport')} onClick={close}>×</button>
      </header>
      <fieldset disabled={busy}>
        <label>{t('canvas.exportScope')}
          <select value={selected?'selection':'all'} onChange={e=>{setSelected(e.target.value==='selection');setMessage('');}}>
            <option value="all">{t('canvas.exportAll')}</option>
            <option value="selection" disabled={!selection.nodes.size&&!selection.edges.size}>{t('canvas.exportSelection')}</option>
          </select>
        </label>
        <label>{t('canvas.exportFormat')}
          <select value={options.format} onChange={e=>update({format:e.target.value as ExportOptions['format']})}>
            <option value="png">PNG</option><option value="svg">SVG</option>
          </select>
        </label>
        {options.format==='png' && <label>{t('canvas.exportScale')}
          <select value={options.scale} onChange={e=>update({scale:Number(e.target.value)})}>
            {[0.2,0.5,1,1.5,2,3,4,5].map(scale=><option key={scale} value={scale}>{scale}×</option>)}
          </select>
        </label>}
        <label>{t('canvas.exportTheme')}
          <select value={options.theme} onChange={e=>update({theme:e.target.value as ExportOptions['theme']})}>
            <option value="light">{t('canvas.exportLight')}</option><option value="dark">{t('canvas.exportDark')}</option>
          </select>
        </label>
        {(['transparent','hideContent','logo'] as const).map(key=><label key={key} className="canvas-export-toggle">
          <input type="checkbox" checked={options[key]} onChange={e=>update({[key]:e.target.checked})}/>
          {t('canvas.'+key)}
        </label>)}
      </fieldset>
      <div role="status">{message}</div>
      <button type="submit" disabled={busy}>{t(busy?'canvas.exporting':'canvas.downloadImage')}</button>
    </form>
  </dialog>;
}
