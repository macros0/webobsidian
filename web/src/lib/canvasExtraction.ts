import {readCanvas,serializeCanvas,type CanvasData} from './canvas';

export type ExtractionResult='saved'|'exists'|'failed'|'copy'|'changed';
type IO={
  write:(path:string,content:string,version:string)=>Promise<{version?:string}>;
  read:(path:string)=>Promise<{content:string;version?:string}>;
  current:()=>boolean;
  accept:(version:string)=>void;
};

/** The source is touched only after the new file has been read back and checked. */
export async function saveExtraction(source:string,version:string,target:string,child:CanvasData,parent:CanvasData,io:IO):Promise<ExtractionResult> {
  if(!version||!io.current())return 'changed';
  const content=serializeCanvas(child);
  let created=false;
  try {
    const saved=await io.write(target,content,'');
    created=true;
    if(!io.current())return 'copy';
    const copy=await io.read(target);
    if(!saved.version||copy.version!==saved.version||copy.content!==content)return 'copy';
    readCanvas(copy.content);
    if(!io.current())return 'copy';
    const next=await io.write(source,serializeCanvas(parent),version);
    if(!next.version||!io.current())return 'copy';
    io.accept(next.version);
    return 'saved';
  } catch(error) {
    if(created)return 'copy';
    return (error as {status?:number})?.status===409?'exists':'failed';
  }
}

export function extractionPath(source:string,name:string) {
  const clean=name.trim().replace(/\.canvas$/i,'').trim();
  if(!clean||clean==='.'||clean==='..'||/[\\/:*?"<>|\x00-\x1f]/.test(clean))return;
  return source.slice(0,source.lastIndexOf('/')+1)+clean+'.canvas';
}
