import type {PDFDocumentLoadingTask,PDFDocumentProxy} from 'pdfjs-dist';
import {api} from './api';
import {pdfAssetBase} from './pdfAssets';
import {parsePdfFragment} from './pdfFragments';
import type {CanvasNode,FileNode,Rect} from './canvas';

export const isPdf=(node:CanvasNode):node is FileNode=>node.type==='file' && /\.pdf$/i.test(node.file);
export const pinned=(node:FileNode)=>new URLSearchParams(node.subpath?.replace(/^#/,'')).get('pinned')==='true';
export const pdfPage=(node:FileNode)=>parsePdfFragment(node.subpath??'').page??1;
export const pagePath=(page:number)=>'#page='+page+'&pinned=true';

type PdfEntry={users:number;task?:PDFDocumentLoadingTask;document:Promise<PDFDocumentProxy>};
const documents=new Map<string,PdfEntry>();

// Pages of a single document share the worker and the read-only PDF stream.
export function acquirePdf(file:string,scope:string) {
  const key=scope+'\0'+file;
  let active=documents.get(key);
  if(!active) {
    const entry:PdfEntry={users:0,document:import('pdfjs-dist').then(core=>{
      if(!entry.users)throw Error('disposed');
      core.GlobalWorkerOptions.workerSrc=pdfAssetBase+'pdf.worker.min.mjs';
      const task=core.getDocument({url:api.rawUrl(file),isEvalSupported:false,enableXfa:false,useWasm:false,
        cMapUrl:pdfAssetBase+'cmaps/',cMapPacked:true,standardFontDataUrl:pdfAssetBase+'standard_fonts/',wasmUrl:pdfAssetBase+'wasm/'});
      entry.task=task;
      task.onPassword=()=>{void task.destroy().catch(()=>{});};
      return task.promise;
    })};
    active=entry;
    documents.set(key,entry);
  }
  active.users++;
  const entry=active;
  let released=false;
  return {document:entry.document,release(){
    if(released)return;
    released=true;
    if(--entry.users===0) {
      documents.delete(key);
      void entry.task?.destroy().catch(()=>{});
    }
  }};
}

export async function pageSizes(file:string,scope:string,only?:number) {
  const handle=acquirePdf(file,scope);
  try {
    const pdf=await handle.document;
    const sizes:Rect[]=[];
    for(let page=only??1;page<=(only??pdf.numPages);page++) {
      const viewport=(await pdf.getPage(page)).getViewport({scale:1.5});
      sizes.push({x:0,y:0,width:viewport.width,height:viewport.height});
    }
    return sizes;
  } finally {handle.release();}
}

export function layoutPages(file:string,sizes:Rect[],center:{x:number;y:number},zIndex:number,newId:()=>string) {
  let y=center.y;
  return sizes.map(({width,height},i):FileNode=>{
    const node:FileNode={id:newId(),type:'file',file,x:Math.round(center.x-width/2),y,width,height,
      subpath:pagePath(i+1),ratio:width/height,zIndex};
    y+=height+60;
    return node;
  });
}
