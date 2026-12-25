import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {build} from 'esbuild';

test('canvas: presentation navigation and SVG and PNG exports',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'webo-canvas-presentation-'));
 try{
  await build({stdin:{resolveDir:fileURLToPath(new URL('..',import.meta.url)),loader:'tsx',contents:`
import React from 'react';import {createRoot} from 'react-dom/client';
import CanvasView from './src/components/CanvasView';import {useStore} from './src/lib/store';import {api} from './src/lib/api';import './src/styles/obsidian.css';
const wait=()=>new Promise(r=>setTimeout(r,100));const check=(v,m)=>{if(!v)throw Error(m)};
const nodes=[
 {id:'g',type:'group',label:'Private group',collapsed:true,x:0,y:0,width:500,height:400},
 {id:'a',type:'text',text:'## Secret &amp; private',x:50,y:50,width:260,height:180,color:'3',styleAttributes:{shape:'diamond'}},
 {id:'b',type:'file',file:'Private.md',x:680,y:0,width:240,height:200},
 {id:'c',type:'link',url:'https://example.org/secret',x:680,y:390,width:240,height:180},
 {id:'d',type:'file',file:'private.png',x:1100,y:0,width:240,height:200}
];
const edges=[
 {id:'ten',fromNode:'g',toNode:'c',fromSide:'right',toSide:'left',label:'10'},
 {id:'two',fromNode:'g',toNode:'b',fromSide:'right',toSide:'left',label:'2'},
 {id:'back',fromNode:'c',toNode:'g',fromSide:'bottom',toSide:'bottom',label:'Private label '.repeat(16)}
];
const original=JSON.stringify({metadata:{version:'1.0-1.0',frontmatter:{secret:true}},nodes,edges});
let reads=0;
api.draftScope=async()=>({scopeId:'fixture'});
api.read=async()=>{reads++;return {content:'# Private note',version:'v1'};};
const pixel=document.createElement('canvas');pixel.width=pixel.height=2;
pixel.getContext('2d').fillRect(0,0,2,2);
const fetchUrl=window.fetch;
window.fetch=async(url,...args)=>{
 if(!String(url).includes('private.png'))return fetchUrl(url,...args);
 reads++;
 return new Response(await new Promise(resolve=>pixel.toBlob(resolve)));
};
useStore.setState({activePath:'Private.canvas',content:original,dirty:false,save:async()=>{}});
window.run=async()=>{
 check(innerWidth===1440&&innerHeight===1000,'explicit canvas test viewport');
 const host=document.createElement('div');host.style.cssText='height:900px;width:1200px';document.body.classList.add('theme-dark');document.body.append(host);const root=createRoot(host);root.render(<CanvasView/>);await wait();await wait();await wait();
 const vp=host.querySelector('.canvas-view');
 const get=()=>JSON.parse(useStore.getState().content);
 const select=selector=>host.querySelector(selector);
 const command=async detail=>{window.dispatchEvent(new CustomEvent('canvas-command',{detail}));await wait();};
 const key=async (key,options={})=>{window.dispatchEvent(new KeyboardEvent('keydown',{key,...options}));await wait();};
 const pointer=(el,type,x,y,extra={})=>el.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,pointerId:1,clientX:x,clientY:y,...extra}));
 const press=async el=>{const p=el.getBoundingClientRect();pointer(el,'pointerdown',p.x+8,p.y+8);pointer(vp,'pointerup',p.x+8,p.y+8);await wait();};
 await press(select('.canvas-group'));
 await command('setStart');
 check(get().metadata.startNode==='g'&&get().metadata.frontmatter.secret,'first slide preserves metadata');
 const saved=useStore.getState().content;
 const transform=select('.canvas-world').style.transform;
 const request=vp.requestFullscreen;
 let fullscreen=0;
 vp.requestFullscreen=async()=>{fullscreen++;throw Error('disabled');};
 await command('startPresentation');
 check(fullscreen===1&&select('.canvas-presenting')&&select('.canvas-text')&&!select('.canvas-file'),'fullscreen fallback and collapsed slide');
 check(select('.canvas-world').inert,'slide is protected from editing');
 check([...select('.canvas-presentation-controls select').options].slice(1).map(o=>o.value).join()=== 'ten,two','numbered branches');
 await key('PageDown');
 check(select('.canvas-link')&&!select('.canvas-file'),'first branch');
 await key('PageUp');check(select('.canvas-text'),'previous slide');
 await key('ArrowRight');await key('PageDown');await key('PageDown');
 check(select('.canvas-file'),'loop follows remaining branch');
 await key('Escape');
 check(!select('.canvas-presenting')&&select('.canvas-group.selected')&&!select('.canvas-text'),'restored selection and collapsed group');
 check(select('.canvas-world').style.transform===transform&&useStore.getState().content===saved,'restored zoom and original bytes');
 await command('continuePresentation');
 check(select('.canvas-file'),'resumed');
 await command('endPresentation');
 vp.requestFullscreen=request;
 await command('startPresentation');
 check(document.fullscreenElement===vp,'native fullscreen');
 await document.exitFullscreen();
 await wait();
 check(!select('.canvas-presenting')&&select('.canvas-world').style.transform===transform,'restore after native fullscreen exit');
 const downloads=[];
 const createURL=URL.createObjectURL.bind(URL);
 const urls=new Map();
 URL.createObjectURL=blob=>{const url=createURL(blob);urls.set(url,blob);return url;};
 HTMLAnchorElement.prototype.click=function(){downloads.push({name:this.download,blob:urls.get(this.href)});};
 const choose=async(index,value)=>{
   const el=select('.canvas-export').querySelectorAll('select')[index];
   el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));await wait();
 };
 const toggle=async index=>{select('.canvas-export').querySelectorAll('input')[index].click();await wait();};
 const download=async()=>{
   const before=downloads.length;
   select('.canvas-export button[type=submit]').click();
   for(let i=0;i<50&&downloads.length===before;i++)await wait();
   check(downloads.length===before+1,'download '+select('.canvas-export [role=status]').textContent);
   return downloads.at(-1);
 };
 await command('exportSelection');
 await choose(1,'svg');
 const selected=await download();
 const selectionSVG=await selected.blob.text();
 check(selectionSVG.includes('Private group')&&!selectionSVG.includes('Private note')&&!selectionSVG.includes('example.org'),'selection only');
 await choose(0,'all');
 const normal=await download();
 const xml=await normal.blob.text();
 const svg=new DOMParser().parseFromString(xml,'image/svg+xml').documentElement;
 check(svg.localName==='svg'&&svg.querySelector('marker')&&svg.querySelector('image')?.getAttribute('href').startsWith('data:image/png;'),'self-contained vector and image');
 check(xml.includes('Private note')&&xml.includes('Private label')&&Number(svg.getAttribute('width'))>1600,'full captions outside bounds');
 await toggle(0);await toggle(1);await toggle(2);
 const before=reads;
 const hidden=await download();
 const clean=await hidden.blob.text();
 check(hidden.name==='canvas.svg'&&!/secret|private|example.org|data:image/i.test(clean)&&clean.includes('WebObsidian')&&reads===before,'private SVG');
 await choose(1,'png');await choose(2,'2');
 const png=await download();
 check(png.name==='canvas.png'&&png.blob.type==='image/png'&&reads===before,'private PNG '+png.name+' '+png.blob.type+' reads '+before+' → '+reads);
 const bitmap=await createImageBitmap(png.blob);
 const preview=document.createElement('canvas');preview.width=bitmap.width;preview.height=bitmap.height;
 const ctx=preview.getContext('2d');ctx.drawImage(bitmap,0,0);
 const pixels=ctx.getImageData(0,0,bitmap.width,bitmap.height).data;
 check(pixels[3]===0&&pixels.some((v,i)=>i%4===3&&v>0),'transparent background and visible shapes');
 const hiddenSVG=new DOMParser().parseFromString(clean,'image/svg+xml').documentElement;
 check(bitmap.width===2*Number(hiddenSVG.getAttribute('width'))&&bitmap.height===2*Number(hiddenSVG.getAttribute('height')),'PNG scale');
 await toggle(1);await choose(2,'1');
 const image=await download();
 check(image.name==='Private.png'&&reads>before,'normal PNG');
 select('.canvas-export header button').click();await wait();
 check(!select('.canvas-export')&&useStore.getState().content===saved,'export preserves board');
 await command('addSlide');
 check(get().nodes[0].ratio===16/9&&get().metadata.startNode==='g','add slide keeps first');
 await command('wrapSlide');
 check(get().nodes[0].width>=1240&&get().nodes[0].height>=715,'wrap selection with padding');
 root.unmount();host.remove();return true;
};
`},bundle:true,format:'iife',platform:'browser',loader:{'.woff2':'file','.woff':'file','.ttf':'file'},define:{'import.meta.env.DEV':'false'},outfile:join(dir,'fixture.js'),logLevel:'silent'});
  await writeFile(join(dir,'index.html'),'<meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><script src="fixture.js"></script>');
  await writeFile(join(dir,'runner.cjs'),`const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(dir,'profile'))});app.whenReady().then(async()=>{const w=new BrowserWindow({show:false,width:1440,height:1000,webPreferences:{backgroundThrottling:false}});await w.loadFile(${JSON.stringify(join(dir,'index.html'))});w.webContents.debugger.attach('1.3');await w.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});const deadline=Date.now()+4000;while(!(await w.webContents.executeJavaScript('innerWidth===1440&&innerHeight===1000'))){if(Date.now()>deadline)throw Error('Canvas viewport did not settle');await new Promise(r=>setTimeout(r,20));}const r=await w.webContents.executeJavaScript('window.run().catch(e=>({failure:e.stack}))',true);if(r?.failure)throw Error(r.failure);console.log('CANVAS_PRESENTATION_PASS');w.destroy();app.quit();}).catch(e=>{console.error(e);app.exit(1)});`);
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const {stdout}=await promisify(execFile)(createRequire(import.meta.url)('electron'),[...(process.platform==='linux'?['--ozone-platform=headless']:[]),join(dir,'runner.cjs')],{env,windowsHide:true,timeout:60000});assert.match(stdout,/CANVAS_PRESENTATION_PASS/);
 }finally{assert.ok(dir.startsWith(join(tmpdir(),'webo-canvas-presentation-')));await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
});
