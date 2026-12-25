import {readCanvas} from './canvas';
import {renderMarkdown} from './markdown';
import {t} from './i18n/runtime';
import {api} from './api';
import {createCanvasPreview,destroyCanvasEmbed} from './canvasEmbedView';
export {destroyCanvasEmbed} from './canvasEmbedView';

export function createCanvasEmbed(target:string,origin:string,onOpen:(target:string,origin:string,kind:'wiki'|'markdown')=>void,kind:'wiki'|'markdown'='wiki'):HTMLElement{
  const hash=target.indexOf('#');
  const file=hash<0?target:target.slice(0,hash);
  let title=file,id=hash<0?'':target.slice(hash+1);
  if(kind==='markdown')try{title=decodeURIComponent(file);id=decodeURIComponent(id)}catch{}
  const read=async (signal:AbortSignal)=>{
    const resolved=await api.resolve(file,origin,kind);
    if(signal.aborted || !resolved.path)throw Error('Canvas unavailable');
    const result=await api.read(resolved.path);
    return {path:resolved.path,raw:typeof result==='string'?result:result.content};
  };
  return createCanvasPreview(title,async signal=>(await read(signal)).raw,
    ()=>onOpen(target,origin,kind),title.split('/').pop()?.replace(/\.canvas$/i,''),
    id?async signal=>{
      const {path,raw}=await read(signal);
      const node=readCanvas(raw,{recoverEntries:true}).nodes.find(n=>n.id===id);
      const card=document.createElement('div');
      card.className='canvas-card-embed markdown-preview';
      card.dataset.embedSource=path;
      if(!node) {card.textContent=t('canvas.missingCard');return card;}
      if(node.type==='text') {
        card.innerHTML=await renderMarkdown(node.text,{sourcePath:path,rawUrl:(file,from)=>api.rawUrl(file,from)});
      } else if(node.type==='file' && /\.(md|markdown)$/i.test(node.file)){
        card.dataset.embedSource=node.file;
        const result=await api.read(node.file);
        card.innerHTML=await renderMarkdown(typeof result==='string'?result:result.content,{sourcePath:node.file,rawUrl:(file,from)=>api.rawUrl(file,from)});
      } else if(node.type==='file' && /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(node.file)){
        const image=document.createElement('img');image.src=api.rawUrl(node.file);image.alt=node.file;card.append(image);
      } else card.textContent=node.type==='group'?node.label??'':node.type==='link'?node.url:node.file;
      return card;
    }:undefined,id?t('canvas.missingCard'):undefined);
}

export function mountCanvasEmbeds(root:HTMLElement,fallbackOrigin:string,onOpen:(target:string,origin:string,kind:'wiki'|'markdown')=>void):()=>void{
  const embeds:HTMLElement[]=[];
  for(const link of root.querySelectorAll<HTMLAnchorElement>('a.canvas-embed[data-href]')){
    const target=link.dataset.href;if(!target)continue;
    let origin=link.closest<HTMLElement>('[data-embed-source]')?.dataset.embedSource??fallbackOrigin;
    try{const url=new URL(link.href,document.baseURI);if(url.origin===location.origin)origin=url.searchParams.get('from')??origin}catch{}
    const embed=createCanvasEmbed(target,origin,onOpen,link.dataset.linkKind==='markdown'?'markdown':'wiki');embeds.push(embed);link.replaceWith(embed);
  }
  return ()=>embeds.forEach(destroyCanvasEmbed);
}
