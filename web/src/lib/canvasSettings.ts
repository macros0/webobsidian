import {useEffect, useState} from 'react';
import {loadDraftScope, isDraftScopeCurrent, draftScopeEpoch} from './store';

import {readAppearance,type Palette,type Template,type CanvasStyle} from './canvasAppearance';
export type {Template} from './canvasAppearance';
const defaults = {
  textWidth:250, textHeight:60, fileWidth:400, fileHeight:260,
  portals:true, pdfPages:true, presentations:true, directionalSlides:false, directionShortcuts:false, imageExport:true, fullscreen:true, autoLinks:false, detailZoom:20, groupTools:true, focusTools:true,
  grid:24, snap:false, dynamicHeight:false, styles:true, connections:true,
  colors:[] as string[], templates:[] as Template[], customStyles:[] as CanvasStyle[],
  palette:'',palettes:[] as Palette[],
};
export type CanvasSettings = typeof defaults;
const changed = 'canvas-settings-change';

function read(key:string):CanvasSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
    const config = {...defaults};
    for (const field of ['textWidth','textHeight','fileWidth','fileHeight','grid'] as const) {
      const value = saved[field];
      if (Number.isInteger(value) && value >= (field==='grid'?4:60) && value<=4000) config[field]=value;
    }
    for (const field of ['snap','dynamicHeight','styles','connections','groupTools','focusTools','portals','pdfPages','presentations','directionalSlides','directionShortcuts','fullscreen','imageExport','autoLinks'] as const) {
      if (typeof saved[field]==='boolean') config[field]=saved[field];
    }
    if(Number.isInteger(saved.detailZoom) && saved.detailZoom>=0 && saved.detailZoom<=100) config.detailZoom=saved.detailZoom;
    return {...config,...readAppearance(saved)};
  } catch {return defaults;}
}

export function useCanvasSettings() {
  const [scope,setScope]=useState('');
  const [settings,setSettings]=useState(defaults);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    let active=true;
    const init=()=>{
      setScope('');
      setSettings(defaults);
      const epoch=draftScopeEpoch();
      loadDraftScope().then(id=>{
        if(active && isDraftScopeCurrent(id,epoch)) {
          setScope(id);
          setSettings(read('canvas:'+id));
          setFailed(false);
        }
      }).catch(()=>{if(active && epoch===draftScopeEpoch()) setFailed(true);});
    };
    init();
    window.addEventListener('draft-scope-change',init);
    return ()=>{active=false;window.removeEventListener('draft-scope-change',init);};
  },[]);
  useEffect(()=>{
    if(!scope) return;
    const reload=()=>setSettings(read('canvas:'+scope));
    window.addEventListener(changed,reload);
    window.addEventListener('storage',reload);
    return ()=>{
      window.removeEventListener(changed,reload);
      window.removeEventListener('storage',reload);
    };
  },[scope]);
  function update(patch:Partial<CanvasSettings>) {
    if(!scope || !isDraftScopeCurrent(scope,draftScopeEpoch())) return;
    try {
      const key='canvas:'+scope;
      const next={...read(key),...patch};
      if(patch.colors && next.palette)next.palettes=next.palettes.map(p=>p.name===next.palette?{...p,colors:patch.colors!}:p);
      localStorage.setItem(key,JSON.stringify(next));
      setFailed(false);
      window.dispatchEvent(new Event(changed));
    } catch {setFailed(true);}
  }
  return {settings,scope,update,failed,ready:!!scope};
}
