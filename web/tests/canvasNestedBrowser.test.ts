import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,mkdir,cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {build} from 'esbuild';
import {pdfAssetBase} from '../src/lib/pdfAssets';

function samplePdf(){
 const stream=(text:string,y=700)=>{const data=`BT /F1 24 Tf 40 ${y} Td (${text}) Tj ET`;return `<< /Length ${data.length} >>\nstream\n${data}\nendstream`};
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>',stream('First PDF page'),
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 800 600] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>',stream('Second PDF page',500),
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
 let result='%PDF-1.4\n';const offsets=[0];objects.forEach((o,i)=>{offsets.push(result.length);result+=`${i+1} 0 obj\n${o}\nendobj\n`});
 const xref=result.length;result+=`xref\n0 8\n0000000000 65535 f \n`+offsets.slice(1).map(n=>`${String(n).padStart(10,'0')} 00000 n \n`).join('');
 return result+`trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
}

test('Canvas portals, extraction and PDF page cards',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'webo-canvas-nested-'));
 try{
  await build({stdin:{resolveDir:fileURLToPath(new URL('..',import.meta.url)),loader:'tsx',contents:`
   import React from 'react';import {createRoot} from 'react-dom/client';
   import CanvasView from './src/components/CanvasView';
   import {useStore,documentSessions} from './src/lib/store';
   import {api} from './src/lib/api';import './src/styles/obsidian.css';
   const wait=()=>new Promise(r=>setTimeout(r,50));
   const check=(ok,msg)=>{if(!ok)throw Error(msg)};
   const until=async(fn,msg)=>{const end=Date.now()+12000;while(!fn()&&Date.now()<end)await wait();check(fn(),msg+' '+document.body.textContent)};
   const node=(id,type,x,y,extra)=>({id,type,x,y,width:300,height:200,...extra});
   const original=JSON.stringify({nodes:[
     node('source','text',0,0,{text:'Card A'}),
     node('portal','file',420,0,{file:'B.canvas',portal:true,width:460,height:320}),
     node('missing','file',0,350,{file:'Missing.canvas',portal:true}),
     node('pdf','file',420,420,{file:'sample.pdf',width:320,height:400}),
   ],edges:[]});
   const contents=new Map([['A.canvas',original],['B.canvas',JSON.stringify({nodes:[
     node('nested','text',0,0,{text:'Card B'}),node('cycle','file',0,300,{file:'A.canvas',portal:true}),
   ],edges:[]})]]);
   const versions=new Map([['A.canvas','first'],['B.canvas','second']]);
   const writes=[];
   let failSource=false;
   api.draftScope=async()=>({scopeId:'fixture'});
   api.read=async path=>{if(!contents.has(path))throw Error('missing');return {path,content:contents.get(path),version:versions.get(path)};};
   api.tree=async()=>({name:'/',path:'',type:'folder',children:[]});
   api.write=async(path,content,base)=>{
     writes.push([path,base]);
     if(base!==(versions.get(path)??'')||failSource&&path==='A.canvas')throw Object.assign(Error('conflict'),{status:409});
     const version='saved'+writes.length;contents.set(path,content);versions.set(path,version);
     return {ok:true,path,version};
   };
   const select=selector=>document.querySelector(selector);
   const get=()=>JSON.parse(useStore.getState().content);
   const command=async detail=>{window.dispatchEvent(new CustomEvent('canvas-command',{detail}));await wait();};
   const click=async selector=>{const el=select(selector);check(el,'missing '+selector);el.click();await wait();};
   const pointer=(el,type,x,y)=>el.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,pointerId:1,clientX:x,clientY:y}));
   const press=async el=>{const p=el.getBoundingClientRect();pointer(el,'pointerdown',p.x+8,p.y+8);pointer(select('.canvas-view'),'pointerup',p.x+8,p.y+8);await wait();};
   const extract=async name=>{
     await command('extract');
     const input=select('.canvas-extract input');
     Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,name);
     input.dispatchEvent(new Event('input',{bubbles:true}));await wait();
     await click('.canvas-extract button[type=submit]');
   };
   window.run=async()=>{
     const root=createRoot(document.querySelector('#root'));
     await useStore.getState().openFile('A.canvas');
     root.render(<CanvasView/>);
     await until(()=>select('[data-portal-node="acportal||portal||nested"]'),'nested board');
     check(select('.canvas-portal-body').textContent.includes('Card B')&&select('.canvas-portal-body').textContent.includes('Circular reference'),'cycle');
     check(select('.canvas-portal-body [role=status]')?.textContent.includes('Could not open'),'missing');
     check(get().nodes.length===4,'portal does not copy children');
     await press(select('.canvas-text'));
     const port=select('.canvas-text .port-right').getBoundingClientRect();
     const target=select('[data-portal-node="acportal||portal||nested"]').getBoundingClientRect();
     pointer(select('.canvas-text .port-right'),'pointerdown',port.x+2,port.y+2);
     pointer(select('.canvas-view'),'pointermove',target.x+target.width/2,target.y+target.height/2);
     await wait();
     pointer(select('.canvas-view'),'pointerup',target.x+target.width/2,target.y+target.height/2);
     await wait();
     check(get().edges.length===0&&get().nodes[1].interdimensionalEdges[0].toNode==='acportal||portal||nested','portal connection');
     check(select('.canvas-edge'),'projected connection');
     await press(select('.canvas-portal'));
     await command('portal');
     check(!get().nodes[1].portal&&get().nodes[1].interdimensionalEdges.length===1,'closed portal retains connections');
     await command('portal');
     await until(()=>select('[data-portal-node="acportal||portal||nested"]'),'reopened portal');
     check(select('.canvas-edge'),'reopened connection');
     await until(()=>select('.canvas-pdf-body canvas[data-page="1"]'),'first PDF page');
     await click('.canvas-pdf-controls button:nth-child(3)');
     await until(()=>select('.canvas-pdf-body canvas[data-page="2"]'),'second PDF page');
     await press(select('.canvas-pdf-body'));
     await command('pinPage');
     await until(()=>get().nodes[3].subpath==='#page=2&pinned=true','pin');
     check(get().nodes[3].ratio===undefined,'pin preserves existing ratio');
     check(get().nodes[3].width===320&&get().nodes[3].height===400,'pin stays inside original card');
     await useStore.getState().save();
     await useStore.getState().openFile('B.canvas');
     await useStore.getState().openFile('A.canvas');
     await until(()=>select('.canvas-pdf-pinned canvas[data-page="2"]'),'pinned page after reload');
     await press(select('.canvas-pdf-pinned'));
     await command('layoutPages');
     await until(()=>get().nodes.length===6,'page layout');
     const pages=get().nodes.slice(0,2);
     check(pages[0].ratio===.75&&pages[1].ratio===4/3&&pages[1].y===pages[0].y+pages[0].height+60,'layout spacing');
     await until(()=>select('.canvas-pdf-pinned canvas[data-page="1"]'),'render arranged pages');
     await press(select('.canvas-view'));
     await press(select('.canvas-pdf-pinned'));
     await command('annotate');
     const note=get().nodes.at(-1);
     check(note.type==='text'&&note.x>pages[0].x&&note.y>pages[0].y,'note on page');
     await command('readonly');await command('readonly');
     await press(select('.canvas-text'));
     await useStore.getState().save();
     const before=contents.get('A.canvas');
     failSource=true;
     await extract('Copy');
     await until(()=>select('.canvas-extract [role=alert]'),'failed source write');
     check(contents.get('A.canvas')===before&&useStore.getState().content===before&&contents.has('Copy.canvas'),'source intact and copy exists');
     await click('.canvas-extract header button');
     failSource=false;
     await extract('Child');
     await until(()=>!select('.canvas-extract'),'extraction');
     const child=JSON.parse(contents.get('Child.canvas'));
     const portal=get().nodes.find(n=>n.file==='Child.canvas');
     check(child.nodes[0].text==='Card A'&&portal.portal&&child.metadata.webobsidianParent.node===portal.id,'extracted content');
     check(documentSessions.get('A.canvas').baseVersion===versions.get('A.canvas')&&!useStore.getState().dirty,'saved source session');
     await useStore.getState().openFile('Child.canvas');
     await until(()=>select('.canvas-modes button[title="Back to parent canvas"]'),'parent button');
     await click('.canvas-modes button[title="Back to parent canvas"]');
     await until(()=>select('.canvas-portal.selected'),'return to source portal');
     check(writes.every(([path])=>path.endsWith('.canvas')),'no writes to PDF');
     root.unmount();return 'CANVAS_NESTED_PASS';
   };
  `},bundle:true,format:'iife',platform:'browser',tsconfigRaw:{compilerOptions:{useDefineForClassFields:false,jsx:"react-jsx"}},loader:{'.woff2':'file','.woff':'file','.ttf':'file','.svg':'file'},define:{'import.meta.env.DEV':'false'},outfile:join(dir,'fixture.js'),logLevel:'silent'});
  const assetDir=join(dir,pdfAssetBase.slice(1));await mkdir(assetDir,{recursive:true});
  const pkg=fileURLToPath(new URL('../../node_modules/pdfjs-dist/',import.meta.url));
  await cp(join(pkg,'build/pdf.worker.min.mjs'),join(assetDir,'pdf.worker.min.mjs'));
  for(const name of ['cmaps','standard_fonts','wasm'])await cp(join(pkg,name),join(assetDir,name),{recursive:true});
  await writeFile(join(dir,'sample.pdf'),samplePdf());
  await writeFile(join(dir,'index.html'),'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><body class="theme-dark"><div id="root" style="width:900px;height:1000px"></div><script src="fixture.js"></script>');
  await writeFile(join(dir,'runner.cjs'),`const {app,BrowserWindow}=require('electron'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');app.setPath('userData',${JSON.stringify(join(dir,'profile'))});app.whenReady().then(async()=>{
   const dir=${JSON.stringify(dir)},server=http.createServer((req,res)=>{const url=new URL(req.url,'http://fixture');if(url.pathname==='/api/files/content'&&url.searchParams.get('path')==='Attachments/document.pdf'){res.writeHead(404).end();return}const name=decodeURIComponent(req.url.split('?')[0]),p=path.resolve(dir,'.'+(name==='/'?'/index.html':name==='/api/files/content'?'/sample.pdf':name));if(!p.startsWith(dir+path.sep)){res.writeHead(403).end();return}try{res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; worker-src 'self'; connect-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; object-src 'none'" );res.setHeader('Content-Type',({'.mjs':'text/javascript','.js':'text/javascript','.css':'text/css','.pdf':'application/pdf','.html':'text/html'})[path.extname(p)]||'application/octet-stream');res.end(fs.readFileSync(p))}catch{res.writeHead(404).end()}});await new Promise(r=>server.listen(0,'127.0.0.1',r));
   const w=new BrowserWindow({show:false,width:1100,height:1600,webPreferences:{backgroundThrottling:false}});w.webContents.on('console-message',(_e,l,m)=>{if(l>=2)console.error(m)});await w.loadURL('http://127.0.0.1:'+server.address().port);w.webContents.debugger.attach('1.3');await w.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width:1100,height:1600,deviceScaleFactor:1,mobile:false});console.log(await w.webContents.executeJavaScript('window.run()'));w.destroy();server.close();app.quit()}).catch(e=>{console.error(e);app.exit(1)});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const {stdout}=await promisify(execFile)(createRequire(import.meta.url)('electron'),[...(process.platform==='linux'?['--ozone-platform=headless']:[]),join(dir,'runner.cjs')],{env,windowsHide:true,timeout:90000});
  assert.match(stdout,/CANVAS_NESTED_PASS/);
 }finally{assert.ok(dir.startsWith(join(tmpdir(),'webo-canvas-nested-')));await rm(dir,{recursive:true,force:true})}
});
