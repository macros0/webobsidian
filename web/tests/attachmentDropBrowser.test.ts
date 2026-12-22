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

test('dropping files into a note uploads them and inserts links at the drop position', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'webo-attachment-drop-'));
  try {
    await build({ stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'tsx', contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import Workspace from './src/components/Workspace';
      import {api} from './src/lib/api';
      import {useStore,documentSessions} from './src/lib/store';
      import {getActiveEditor} from './src/lib/activeEditor';
      import {defaultVaultPreferences} from './src/lib/vaultPreferences';
      import './src/styles/obsidian.css';

      const wait = ms => new Promise(resolve => setTimeout(resolve, ms ?? 40));
      const check = (condition, message) => {if (!condition) throw Error(message);};
      const settle = async (condition, message) => {
        const deadline = Date.now() + 4000;
        while (!condition() && Date.now() < deadline) await wait();
        check(condition(), message);
      };
      const initial = 'before\\n\\nafter';
      const uploads = [];
      let delayUpload;
      let releaseUpload;
      const names = new Set();
      api.draftScope = async () => ({scopeId:'attachment-drop'});
      api.tags = async () => ({tags:[]});
      api.propertyTypes = async () => ({types:{}});
      api.getSettings = async () => ({ui:{}});
      api.read = async () => ({content:initial,version:'v1'});
      api.write = async (path,content) => ({ok:true,path,version:'v2'});
      window.fetch = async (url, options) => {
        if (url === '/api/settings/vault-preferences') return Response.json({
          values:defaultVaultPreferences, sources:{}, warnings:[], vaultPath:'/test'
        });
        if (url === '/api/files/upload') {
          const form = options.body, file = form.get('file'), sourcePath = form.get('sourcePath');
          check(file instanceof File, 'real upload sends a File');
          uploads.push({name:file.name,sourcePath});
          let name = file.name;
          if (names.has(name)) name = name.replace(/(\\.[^.]+)$/, '-1$1');
          names.add(name);
          if (delayUpload) await new Promise(resolve => {releaseUpload=resolve;});
          return Response.json({ok:true,path:'Notes/attachments/'+name,relativePath:'attachments/'+encodeURIComponent(name),size:file.size});
        }
        return Response.json({});
      };

      function drop(view, files, position) {
        const transfer = new DataTransfer();
        for (const file of files) transfer.items.add(file);
        const rect = view.coordsAtPos(position);
        check(rect, 'drop target has DOM coordinates');
        const coordinates = {x:Math.round(rect.left), y:Math.round((rect.top+rect.bottom)/2)};
        const point = view.posAtCoords(coordinates, false);
        const event = new DragEvent('drop', {
          bubbles:true, cancelable:true, dataTransfer:transfer, clientX:coordinates.x, clientY:coordinates.y
        });
        view.contentDOM.dispatchEvent(event);
        check(event.defaultPrevented, 'browser file drop is consumed');
        return point;
      }

      window.run = async () => {
        useStore.setState({authed:true,activePath:null,content:'',dirty:false,showInlineTitle:false,viewMode:'source'});
        const host = document.querySelector('#root');
        host.style.cssText = 'height:800px;width:1200px';
        const root = createRoot(host);
        root.render(<Workspace/>);
        await wait();
        await useStore.getState().openFile('Notes/Main.md');
        await settle(() => getActiveEditor()?.state.doc.toString() === initial, 'note editor ready');
        const view = getActiveEditor();
        view.dispatch({selection:{anchor:0,head:6}});
        const docx = '2.06_ZHCM_PA_ФС_СЭДО СФР v1.27.docx';
        const files = [
          new File(['word bytes'],docx,{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}),
          new File(['pdf bytes'],'report.pdf',{type:'application/pdf'}),
          new File(['archive bytes'],'archive.zip'),
          new File(['photo bytes'],'photo.png',{type:'image/png'}),
          new File(['RAW CONTENT MUST NOT BE INSERTED'],'example.txt',{type:'text/plain'}),
        ];
        const point = drop(view, files, 8);
        const links = '[[2.06_ZHCM_PA_ФС_СЭДО СФР v1.27.docx|'+docx+']]\\n[[report.pdf|report.pdf]]\\n[[archive.zip|archive.zip]]\\n![[photo.png]]\\n[[example.txt|example.txt]]\\n';
        const expected = initial.slice(0,point)+links+initial.slice(point);
        await settle(() => uploads.length === files.length && view.state.doc.toString() === expected,
          'mixed drop must upload and insert every link; actual: '+view.state.doc.toString());
        check(uploads.every(upload => upload.sourcePath === 'Notes/Main.md'), 'uploads use the receiving note');
        check(uploads.map(upload => upload.name).join('|') === files.map(file => file.name).join('|'), 'filenames and order preserved');
        await wait(100);
        check(view.state.doc.toString() === expected, 'CodeMirror must not insert raw file contents');

        useStore.getState().setViewMode('live');
        await wait(100);
        const duplicate = '[[report-1.pdf|report.pdf]]\\n';
        const livePoint = drop(view, [files[1]], 0);
        await settle(() => view.state.doc.toString() === expected.slice(0,livePoint)+duplicate+expected.slice(livePoint), 'Live Preview inserts returned collision-free path');

        useStore.getState().setViewMode('reading');
        await settle(() => view.state.readOnly, 'reading view becomes read-only');
        const readOnlyDoc = view.state.doc.toString();
        drop(view, [files[0]], 0);
        await wait(200);
        check(uploads.length === 6 && view.state.doc.toString() === readOnlyDoc, 'read-only note receives no upload or insertion');

        useStore.getState().setViewMode('source');
        await settle(() => !view.state.readOnly, 'source edit mode restored');
        delayUpload = true;
        drop(view, [new File(['late'],'late.txt'),new File(['ignored'],'later.txt')], 0);
        await settle(() => releaseUpload, 'upload is in flight');
        await useStore.getState().openFile('Notes/Other.md');
        await settle(() => getActiveEditor() !== view && getActiveEditor()?.state.doc.toString() === initial, 'another note opened');
        releaseUpload();
        await wait(200);
        check(uploads.length === 7 && getActiveEditor().state.doc.toString() === initial, 'late upload must not modify the new note');
        root.unmount();
        for (const session of documentSessions.values()) session.dispose();
        return true;
      };
    ` }, bundle:true, format:'iife', platform:'browser', loader:{'.woff2':'file','.woff':'file','.ttf':'file'}, define:{'import.meta.env.DEV':'false'}, outfile:join(dir,'fixture.js'), logLevel:'silent' });
    await writeFile(join(dir,'index.html'), '<meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><div id="root"></div><script src="fixture.js"></script>');
    await writeFile(join(dir,'runner.cjs'), `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(join(dir,'profile'))});app.whenReady().then(async()=>{const w=new BrowserWindow({show:false,width:1440,height:1000,webPreferences:{backgroundThrottling:false}});await w.loadFile(${JSON.stringify(join(dir,'index.html'))});const result=await w.webContents.executeJavaScript('window.run().catch(e=>({failure:e.stack}))');if(result?.failure)throw Error(result.failure);console.log('ATTACHMENT_DROP_PASS');w.destroy();app.quit();}).catch(e=>{console.error(e);app.exit(1)});`);
    const env = {...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await promisify(execFile)(createRequire(import.meta.url)('electron'), [...(process.platform==='linux'?['--ozone-platform=headless']:[]),join(dir,'runner.cjs')], {env,windowsHide:true,timeout:60000});
    assert.match(stdout,/ATTACHMENT_DROP_PASS/);
  } finally {
    assert.ok(dir.startsWith(join(tmpdir(),'webo-attachment-drop-')));
    await rm(dir,{recursive:true,force:true});
  }
});
