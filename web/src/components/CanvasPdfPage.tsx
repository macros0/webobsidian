import {useEffect,useRef,useState} from 'react';
import type {RenderTask} from 'pdfjs-dist';
import {acquirePdf,pdfPage,pinned} from '../lib/canvasPdf';
import type {FileNode} from '../lib/canvas';
import {t} from '../lib/i18n/runtime';

type Props={
  node:FileNode;
  scope:string;
  onPage:(page:number)=>void;
  onPin?:(page:number)=>void;
  open:(page:number)=>void;
};

export function CanvasPdfPage({node,scope,onPage,onPin,open}:Props) {
  const ref=useRef<HTMLCanvasElement>(null);
  const [page,setPage]=useState(pdfPage(node));
  const [count,setCount]=useState(0);
  const [error,setError]=useState(false);
  const fixed=pinned(node);
  const current=fixed?pdfPage(node):page;
  useEffect(()=>{setPage(pdfPage(node));},[node.file,node.subpath]);
  useEffect(()=>{onPage(current);},[current,onPage]);
  useEffect(()=>{
    const canvas=ref.current!;
    let stopped=false;
    let task:RenderTask|undefined;
    let handle:ReturnType<typeof acquirePdf>|undefined;
    const render=async()=>{
      handle=acquirePdf(node.file,scope);
      const doc=await handle.document;
      if(stopped)return;
      setCount(doc.numPages);
      const pdfPage=await doc.getPage(current);
      if(stopped)return;
      const base=pdfPage.getViewport({scale:1});
      const scale=Math.min(3,Math.max(1.5,node.width*window.devicePixelRatio/base.width),
        4096/Math.max(base.width,base.height));
      const viewport=pdfPage.getViewport({scale});
      canvas.width=Math.ceil(viewport.width);
      canvas.height=Math.ceil(viewport.height);
      task=pdfPage.render({canvas,viewport});
      await task.promise;
      if(!stopped)canvas.dataset.page=String(current);
    };
    setError(false);
    delete canvas.dataset.page;
    const observer=new IntersectionObserver(entries=>{
      if(stopped||!entries.some(entry=>entry.isIntersecting))return;
      observer.disconnect();
      void render().catch(()=>{if(!stopped)setError(true);});
    },{rootMargin:'320px'});
    observer.observe(canvas);
    return ()=>{
      stopped=true;
      observer.disconnect();
      task?.cancel();
      handle?.release();
    };
  },[node.file,scope,current]);
  return <div className="canvas-pdf-body">
    <canvas ref={ref} aria-label={node.file+' · '+current} hidden={error}/>
    {error && <span role="alert">{t('canvas.pdfFailed')}</span>}
    {!fixed && <div className="canvas-pdf-controls" onPointerDown={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}>
      <button title={t('canvas.previousPage')} disabled={current<=1} onClick={()=>setPage(current-1)}>←</button>
      <button title={t('canvas.openPdf')} onClick={()=>open(current)}>{current} / {count||'…'}</button>
      <button title={t('canvas.nextPage')} disabled={current>=count} onClick={()=>setPage(current+1)}>→</button>
      {onPin && <button title={t('canvas.pinPage')} disabled={!count||error} onClick={()=>onPin(current)}>{t('canvas.pinPage')}</button>}
    </div>}
  </div>;
}
