import {useEffect} from 'react';
import {t} from '../lib/i18n/runtime';
import type {CanvasData} from '../lib/canvas';
import {slideChoices,slideName,type SlideAction,type SlideHistory} from '../lib/canvasPresentation';

type Props = {
  data:CanvasData;
  history:SlideHistory;
  step:(action:SlideAction)=>void;
  directional:boolean;
  stop:()=>void;
  fullscreen:()=>void;
};

const directions={ArrowLeft:'left',ArrowRight:'right',ArrowUp:'top',ArrowDown:'bottom'} as const;

export function CanvasPresentation({data,history,step,stop,fullscreen,directional}:Props) {
  const slide=history.at(-1)!.node;
  const choices=slideChoices(data,slide);
  const current=data.nodes.find(n=>n.id===slide);
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{
      if(event.ctrlKey||event.metaKey||event.altKey) return;
      if(event.key==='Escape') stop();
      else if(event.key in directions) {
        const side=directions[event.key as keyof typeof directions];
        step(directional?{side}:side==='left'?'previous':'next');
      }
      else if(event.key==='PageUp')step('previous');
      else if(event.key==='PageDown'||event.key===' ')step('next');
      else if(/^[1-9]$/.test(event.key)){
        const edge=choices.find(e=>e.label?.trim()===event.key);
        if(edge)step({edge:edge.id});
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown',key,true);
    return ()=>window.removeEventListener('keydown',key,true);
  },[step,stop,choices,directional]);
  return <div className="canvas-toolbar canvas-presentation-controls" onPointerDown={e=>e.stopPropagation()}>
    <button title={t('canvas.previousSlide')} disabled={history.length<=1} onClick={()=>step('previous')}>←</button>
    <span aria-live="polite">{history.length} · {current?slideName(current):''}</span>
    <button title={t('canvas.nextSlide')} disabled={!choices.length} onClick={()=>step('next')}>→</button>
    {choices.length>1 && <select aria-label={t('canvas.branch')} value="" onChange={event=>step({edge:event.target.value})}>
      <option value="" disabled>{t('canvas.branch')}</option>
      {choices.map((edge,index)=>{
        const target=data.nodes.find(n=>n.id===edge.toNode)!;
        return <option key={edge.id} value={edge.id}>{edge.label||index+1} · {slideName(target)}</option>;
      })}
    </select>}
    <button title={t('canvas.fullscreen')} onClick={fullscreen}>⛶</button>
    <button title={t('canvas.endPresentation')} onClick={stop}>×</button>
  </div>;
}
