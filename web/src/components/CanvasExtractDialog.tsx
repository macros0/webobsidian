import {useEffect,useRef,useState} from 'react';
import {extractionPath,type ExtractionResult} from '../lib/canvasExtraction';
import {t} from '../lib/i18n/runtime';

type Props={
  source:string;
  submit:(path:string)=>Promise<ExtractionResult>;
  close:()=>void;
  open:(path:string)=>void;
};

export function CanvasExtractDialog({source,submit,close,open}:Props) {
  const ref=useRef<HTMLDialogElement>(null);
  const [name,setName]=useState(source.split('/').pop()?.replace(/\.canvas$/i,'')+' - '+t('canvas.selectionName'));
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState<ExtractionResult>();
  const path=extractionPath(source,name);
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  const save=async()=>{
    if(!path||busy)return;
    setBusy(true);
    try {
      const status=await submit(path);
      if(status==='saved')close();
      else setResult(status);
    } finally {setBusy(false);}
  };
  return <dialog className="canvas-export canvas-extract" ref={ref} onCancel={event=>{if(busy)event.preventDefault();else close();}}
    onPointerDown={e=>e.stopPropagation()}>
    <form onSubmit={event=>{event.preventDefault();void save();}}>
      <header><strong>{t('canvas.extract')}</strong>
        <button type="button" disabled={busy} onClick={close} aria-label={t('canvas.close')}>×</button>
      </header>
      <label>{t('canvas.newBoardName')}
        <input autoFocus value={name} onFocus={e=>e.target.select()} disabled={busy||result==='copy'}
          onChange={event=>{setName(event.target.value);setResult(undefined);}}/>
      </label>
      <div role="status">{path??t('canvas.invalidBoardName')}</div>
      {result && <div role="alert">{t('canvas.extract.'+result)}</div>}
      {result==='copy' && path?<button type="button" onClick={()=>open(path)}>{t('canvas.openBoard')}</button>:
        <button type="submit" disabled={!path||busy}>{t(busy?'canvas.extracting':'canvas.createBoard')}</button>}
    </form>
  </dialog>;
}
