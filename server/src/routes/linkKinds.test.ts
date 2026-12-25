import {afterAll,beforeAll,expect,it,vi} from 'vitest';
import express from 'express';
import type {Server} from 'node:http';
vi.mock('../middleware/auth.js',()=>({requireAuth:(_req:unknown,_res:unknown,next:()=>void)=>next()}));
vi.mock('../services/indexing/coordinator.js',()=>({indexing:{isStarted:false}}));
import {searchRouter} from './search.js';
import {publishFilePaths} from '../services/fileindex.js';
import {publishLinkState} from '../services/links.js';
import {indexDocument} from '../services/canvasIndex.js';
let server:Server,base:string;
beforeAll(async()=>{publishFilePaths(['Media/shot%20one.md','Media/shot one.md','Media/shot #1.md','Media/shot %231.md']);const app=express();app.use(express.json());app.use('/api',searchRouter);server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;});
afterAll(async()=>{if(server)await new Promise<void>(r=>server.close(()=>r()));});
it('resolves a board alias and returns card references and automatic destinations',async()=>{
 const board='Folder/Board.canvas';
 const note='Folder/Target.md';
 publishLinkState({notes:[
  [board,indexDocument(board,JSON.stringify({metadata:{frontmatter:{aliases:['План']}},nodes:[{id:'a',type:'text',text:'[[Target]]'}]}))],
  [note,indexDocument(note,'---\ncanvas-edges: ["[[План]]"]\n---\n[[Board.canvas#a]]')],
 ]});
 const alias=await fetch(base+'/api/resolve?'+new URLSearchParams({target:'План#a'}));
 expect((await alias.json()).path).toBe(board);
 const backlinks=await fetch(base+'/api/backlinks?'+new URLSearchParams({path:note}));
 expect((await backlinks.json()).references).toEqual([{path:board,nodeId:'a'}]);
 try{
  const response=await fetch(base+'/api/canvas-links',{
   method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({paths:[note,board]}),
  });
  const result=await response.json();
  expect(result.links[0].autoTargets).toEqual([board]);
  expect(result.links[1].outgoing).toEqual([{target:'Target',path:note,nodeId:'a'}]);
 }finally{publishLinkState({notes:[]});}
});
it('HTTP resolver separates literal wiki percent filenames from encoded Markdown URLs',async()=>{
 for(const [target,kind,expected] of [
  ['shot%20one','wiki','Media/shot%20one.md'],['shot%20one.md','markdown','Media/shot one.md'],
  ['shot%2520one.md','markdown','Media/shot%20one.md'],['shot%20%231.md','markdown','Media/shot #1.md'],
  ['shot %231','wiki','Media/shot %231.md'],['shot%20%25231.md','markdown','Media/shot %231.md'],
 ]){const response=await fetch(base+'/api/resolve?'+new URLSearchParams({target,kind,from:'Notes/Source.md'}));expect(response.status).toBe(200);expect((await response.json()).path,{target,kind}).toBe(expected);}
});
