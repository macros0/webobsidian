import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { build } from 'esbuild';

test('dragging existing vault files creates links in notes and still moves files into tree folders', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'webo-vault-object-drop-'));
  try {
    await build({ stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'tsx', contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import FileTree from './src/components/FileTree';
      import Workspace from './src/components/Workspace';
      import {api} from './src/lib/api';
      import {useStore,documentSessions} from './src/lib/store';
      import {getActiveEditor} from './src/lib/activeEditor';
      import {defaultVaultPreferences} from './src/lib/vaultPreferences';
      import './src/styles/obsidian.css';

      const wait = ms => new Promise(resolve => setTimeout(resolve, ms ?? 40));
      const check = (condition, message) => {if (!condition) throw Error(message);};
      const settle = async (condition, message) => {
        const deadline = Date.now()+4000;
        while (!condition() && Date.now()<deadline) await wait();
        check(condition(),message);
      };
      const file = path => ({path,name:path.split('/').pop(),type:'file',ext:path.split('.').pop()});
      const folder = (path,children=[]) => ({path,name:path.split('/').pop(),type:'folder',children});
      const tree = folder('',[
        folder('Boards',[file('Boards/План.canvas')]),
        folder('Other',[file('Other/План.canvas')]),
        folder('Notes',[file('Notes/Main.md'),file('Notes/Target.md')]),
        folder('Destination'),file('diagram.svg'),
      ]);
      const initial = 'before\\n\\nafter';
      const moves = [];
      let uploadCount = 0;
      let preferences = {...defaultVaultPreferences};
      api.draftScope = async () => ({scopeId:'vault-object-drop'});
      api.tags = async () => ({tags:[]});
      api.propertyTypes = async () => ({types:{}});
      api.getSettings = async () => ({ui:{}});
      api.read = async () => ({content:initial,version:'v1'});
      api.write = async (path,content) => ({ok:true,path,version:'v2'});
      api.upload = async () => {uploadCount++;throw Error('Vault files must not be uploaded');};
      window.fetch = async url => url === '/api/settings/vault-preferences'
        ? Response.json({values:preferences,sources:{},warnings:[],vaultPath:'/test'}) : Response.json({});

      const row = path => Array.from(document.querySelectorAll('.tree-row')).find(row=>row.dataset.path===path);
      function start(path) {
        const source = row(path);
        check(source,'drag source exists '+path);
        const transfer = new DataTransfer();
        source.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:transfer}));
        check(transfer.getData('text/wo-path')===path,'actual file tree supplied a vault path');
        return {source,transfer};
      }
      function end(drag) {
        drag.source.dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer:drag.transfer}));
      }
      function drop(view,drag,position) {
        const rect = view.coordsAtPos(position);
        check(rect,'drop target has coordinates');
        const x = Math.round(rect.left), y = Math.round((rect.top+rect.bottom)/2);
        const point = view.posAtCoords({x,y},false);
        const args = {bubbles:true,cancelable:true,dataTransfer:drag.transfer,clientX:x,clientY:y};
        view.contentDOM.dispatchEvent(new DragEvent('dragover',args));
        const event = new DragEvent('drop',args);
        view.contentDOM.dispatchEvent(event);
        check(event.defaultPrevented,'vault drag is consumed by the note');
        end(drag);
        return point;
      }

      window.run = async () => {
        useStore.setState({authed:true,activePath:null,content:'',dirty:false,showInlineTitle:false,viewMode:'source',tree,expanded:['Boards','Other','Notes'],showUnsupportedFiles:true,
          renamePath:async(from,to)=>{moves.push([from,to]);},loadTree:async()=>{}});
        const host = document.querySelector('#root');
        host.style.cssText='height:850px;width:1300px;display:flex';
        const root = createRoot(host);
        root.render(<><aside style={{width:270,flexShrink:0}}><FileTree/></aside><Workspace/></>);
        await wait();
        await useStore.getState().openFile('Notes/Main.md');
        // The real store loads the tree during navigation; the fixture keeps it static.
        useStore.setState({tree,expanded:['Boards','Other','Notes']});
        await settle(()=>getActiveEditor()?.state.doc.toString()===initial && !!row('Boards/План.canvas'),'editor and tree ready');
        const view = getActiveEditor();
        const canvas = start('Boards/План.canvas');
        const point = drop(view,canvas,8);
        let expected = initial.slice(0,point)+'[[Boards/План.canvas]]\\n'+initial.slice(point);
        await settle(()=>view.state.doc.toString()===expected,'duplicate canvas names resolve using the correct path');

        useStore.getState().setSelected(['Notes/Target.md','diagram.svg']);
        const multi = start('Notes/Target.md');
        check(JSON.parse(multi.transfer.getData('text/wo-paths')).length===2,'file tree supplied the complete selection');
        const multiPoint = drop(view,multi,0);
        expected = expected.slice(0,multiPoint)+'[[Target]]\\n[[diagram.svg]]\\n'+expected.slice(multiPoint);
        await settle(()=>view.state.doc.toString()===expected,'multiple vault files create links in order');

        preferences = {...preferences,useMarkdownLinks:true,newLinkFormat:'relative'};
        const markdownPoint = drop(view,start('Boards/План.canvas'),0);
        expected = expected.slice(0,markdownPoint)+'[План.canvas](../Boards/'+encodeURIComponent('План.canvas')+')\\n'+expected.slice(markdownPoint);
        await settle(()=>view.state.doc.toString()===expected,'Markdown and relative-link settings are respected');

        useStore.getState().setViewMode('reading');
        await settle(()=>view.state.readOnly,'reading view is read-only');
        drop(view,start('diagram.svg'),0);
        await wait(160);
        check(view.state.doc.toString()===expected,'read-only note receives no links');
        check(uploadCount===0&&moves.length===0,'adding internal links neither uploads nor moves source files');

        const move = start('Boards/План.canvas');
        const destination = row('Destination');
        destination.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:move.transfer}));
        destination.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:move.transfer}));
        end(move);
        await settle(()=>moves.length===1,'tree folder drop still moves the selected file');
        check(moves[0].join('|')==='Boards/План.canvas|Destination/План.canvas','move has the same source and destination behavior');
        root.unmount();
        for(const session of documentSessions.values())session.dispose();
        return true;
      };
    ` }, bundle:true, format:'iife', platform:'browser', loader:{'.woff2':'file','.woff':'file','.ttf':'file'}, define:{'import.meta.env.DEV':'false'}, outfile:join(dir,'fixture.js'), logLevel:'silent' });
    await writeFile(join(dir,'index.html'), '<meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><div id="root"></div><script src="fixture.js"></script>');
    await writeFile(join(dir,'runner.cjs'), `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(dir,'profile'))});app.whenReady().then(async()=>{const w=new BrowserWindow({show:false,width:1440,height:1000,webPreferences:{backgroundThrottling:false}});await w.loadFile(${JSON.stringify(join(dir,'index.html'))});const result=await w.webContents.executeJavaScript('window.run().catch(e=>({failure:e.stack}))');if(result?.failure)throw Error(result.failure);console.log('VAULT_OBJECT_DROP_PASS');w.destroy();app.quit();}).catch(e=>{console.error(e);app.exit(1)});`);
    const env = {...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await promisify(execFile)(createRequire(import.meta.url)('electron'), [...(process.platform==='linux'?['--ozone-platform=headless']:[]),join(dir,'runner.cjs')], {env,windowsHide:true,timeout:60000});
    assert.match(stdout,/VAULT_OBJECT_DROP_PASS/);
  } finally {
    assert.ok(dir.startsWith(join(tmpdir(),'webo-vault-object-drop-')));
    await rm(dir,{recursive:true,force:true});
  }
});
