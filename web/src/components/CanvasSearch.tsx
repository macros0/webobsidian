import {useEffect, useMemo, useState} from 'react';
import {api} from '../lib/api';
import {t} from '../lib/i18n/runtime';
import type {CanvasData} from '../lib/canvas';

type Match = {id:string;edge:boolean;target:string};

export function CanvasSearch({data,show,close}:{data:CanvasData;show:(match?:Match)=>void;close:()=>void}) {
  const [query,setQuery]=useState('');
  const [index,setIndex]=useState(0);
  const [notes,setNotes]=useState(new Map<string,string>());
  const [loading,setLoading]=useState(false);
  const [failed,setFailed]=useState(false);
  const term=query.trim().toLowerCase();
  const files=useMemo(()=>Array.from(new Set(data.nodes.flatMap(n=>
    n.type==='file' && /\.(md|markdown)$/i.test(n.file)?[n.file]:[]))),[data.nodes]);

  useEffect(()=>{
    if(!term || !files.length) {setLoading(false);return;}
    let cancelled=false;
    const queue=files.filter(path=>!notes.has(path));
    if(!queue.length) {setLoading(false);return;}
    setLoading(true);
    const results=new Map(notes);
    async function read() {
      while(!cancelled && queue.length) {
        const path=queue.shift()!;
        try {
          const result=await api.read(path);
          results.set(path,typeof result==='string'?result:result.content);
        } catch {if(!cancelled) setFailed(true);}
      }
    }
    void Promise.all(Array.from({length:Math.min(4,queue.length)},read)).then(()=>{
      if(!cancelled) {setNotes(results);setLoading(false);}
    });
    return ()=>{cancelled=true;};
  },[files,!!term]);

  const matches=useMemo(()=>{
    const list:Match[]=[];
    if(!term) return list;
    const includes=(value:string)=>value.toLowerCase().includes(term);
    for(const node of data.nodes) {
      const content=node.type==='text'?node.text:node.type==='group'?node.label??'':
        node.type==='link'?node.url:node.file+'\n'+(notes.get(node.file)??'');
      if(includes(content)) list.push({id:node.id,edge:false,target:node.id});
    }
    for(const edge of data.edges) {
      if(edge.label && includes(edge.label)) list.push({id:edge.id,edge:true,target:edge.fromNode});
    }
    return list;
  },[data,term,notes]);
  const match=matches[index];
  useEffect(()=>{show(match);},[match?.id,term]);
  const step=(delta:number)=>{
    if(matches.length) setIndex((index+delta+matches.length)%matches.length);
  };
  return <div className="canvas-search" role="search" onPointerDown={e=>e.stopPropagation()}>
    <input type="search" autoFocus aria-label={t('canvas.find')} placeholder={t('canvas.find')}
      value={query} onChange={e=>{setQuery(e.target.value);setIndex(0);}}
      onKeyDown={e=>{
        if(e.key==='Escape') {e.stopPropagation();close();}
        if(e.key==='Enter') {e.preventDefault();step(e.shiftKey?-1:1);}
      }}/>
    <span aria-live="polite">{!term?'':matches.length?`${index+1} / ${matches.length}`:loading?t('canvas.searching'):t('canvas.noMatch')}</span>
    <button title={t('canvas.previous')} disabled={!matches.length} onClick={()=>step(-1)}>↑</button>
    <button title={t('canvas.next')} disabled={!matches.length} onClick={()=>step(1)}>↓</button>
    <button title={t('canvas.close')} onClick={close}>×</button>
    {term && failed && <span role="status">{t('canvas.unavailable')}</span>}
  </div>;
}
