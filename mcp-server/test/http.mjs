import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('real server: HTTP and stdio share tools, versions and scoped keys', { timeout: 60000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'webo-mcp-'));
  const vault = path.join(root, 'vault');
  await mkdir(vault);
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [process.env.MCP_TEST_SERVER_ENTRY ?? 'server/dist/index.js'], {
    cwd: new URL('../../', import.meta.url), windowsHide: true,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: path.join(root, 'data'),
      VAULT_PATH: vault, ALLOWED_ROOTS: vault, WEBOBSIDIAN_PASSWORD: 'mcp-test-only-password',
      WEBOBSIDIAN_MCP_ENABLED: 'true', WEBOBSIDIAN_MCP_PUBLIC_URL: `${base}/mcp`,
      WEBOBSIDIAN_MCP_ALLOWED_ORIGINS: '', NODE_ENV: 'production' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', b => { output += b; });
  child.stderr.on('data', b => { output += b; });
  t.after(async () => {
    child.kill();
    if (child.exitCode === null) await once(child, 'exit');
    await rm(root, { recursive: true, force: true });
  });
  let ready = false;
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error(`server failed: ${output}`);
    try { if ((await fetch(`${base}/healthz`)).ok) { ready = true; break; } } catch {}
    await delay(100);
  }
  assert.ok(ready, output);
  const login = await fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'mcp-test-only-password' }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const makeKey = async scopes => {
    const response = await fetch(`${base}/api/keys`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'mcp-fixture', scopes }) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const full = await makeKey(['read', 'write', 'search']);
  const ro = await makeKey(['read', 'search']);
  const connect = async key => {
    const client = new Client({ name: 'integration', version: '1.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${key}` } },
    }));
    t.after(() => client.close());
    return client;
  };
  const http = await connect(full.key);
  const readonly = await connect(ro.key);
  const connectStdio = async transferDir => {
    const client = new Client({ name: 'local-integration', version: '1.0' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
      env: { ...process.env, WEBOBSIDIAN_BASE_URL: base, WEBOBSIDIAN_API_KEY: full.key,
        WEBOBSIDIAN_TRANSFER_DIR: transferDir } }));
    t.after(() => client.close());
    return client;
  };
  const stdio = await connectStdio('');
  assert.deepEqual((await http.listTools()).tools, (await stdio.listTools()).tools);
  const call = (client, name, args = {}) => client.callTool({ name, arguments: args });
  const data = result => {
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const note = 'Работа/ЭЦП 100%.md';
  assert.ok(!(await call(http, 'write_note', { path: note, content: '# Marker\noriginal', base_version: '' })).isError);
  const read = data(await call(stdio, 'read_note', { path: note }));
  assert.equal(read.content, '# Marker\noriginal');
  await t.test('find, read and edit a UTF-8 attachment through both transports', async () => {
    const created = data(await call(stdio, 'write_attachment', {
      path: 'Отчёт 100%.csv', source_path: note, content: '\uFEFFИмя;Сумма\r\nАнна;10\r\n', encoding: 'utf8', base_version: '',
    }));
    assert.equal(created.path, 'Работа/attachments/Отчёт 100%.csv');
    assert.equal(decodeURIComponent(created.relativePath), 'attachments/Отчёт 100%.csv');
    const args = { path: created.path };
    const original = data(await call(http, 'read_attachment', args));
    assert.equal(original.version, created.version);
    const edit = { ...args, find: 'Анна;10', replace: 'Анна;20', base_version: original.version };
    const changes = await Promise.all([call(http, 'edit_attachment', edit), call(stdio, 'edit_attachment', edit)]);
    assert.equal(changes.filter(r => r.isError).length, 1);
    assert.match(changes.find(r => r.isError).content[0].text, /version_conflict/);
    assert.equal((await call(readonly, 'edit_attachment', edit)).isError, true);
    assert.equal(data(await call(stdio, 'read_attachment', args)).content, '\uFEFFИмя;Сумма\r\nАнна;20\r\n');
    let found;
    for (let i = 0; i < 50; i++) {
      const result = await call(http, 'list_attachments', { query: 'ОТЧЁТ', folder: 'Работа' });
      if (!result.isError && (found = data(result).attachments).length) break;
      await delay(50);
    }
    assert.deepEqual(found, [created.path]);
  });
  await t.test('read DOCX as paginated text and keep raw transfer available', async () => {
    const schema = (await http.listTools()).tools.find(tool => tool.name === 'read_attachment').inputSchema;
    assert.deepEqual(schema.required, ['path']);
    assert.equal(schema.properties.offset.type, 'integer');
    assert.equal(schema.properties.version.type, 'string');
    const rel = 'Работа/ФС v1.27.docx';
    const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body><w:p><w:r><w:t>Привет &amp; 📄</w:t></w:r><w:r><w:t> мир</w:t></w:r></w:p>
      <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Код</w:t></w:r></w:p></w:tc>
      <w:tc><w:p><w:r><w:t>Значение</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
    const bytes = Buffer.from(zipSync({ 'word/document.xml': strToU8(xml), 'word/media/image.png': new Uint8Array(10000) }));
    await writeFile(path.join(vault, rel), bytes);
    const first = await call(http, 'read_attachment', { path: rel, limit: 10 });
    assert.equal(first.content.length, 1);
    const page = data(first);
    assert.equal(page.content, 'Привет & 📄');
    assert.equal(page.nextOffset, 10);
    assert.equal(page.hasMore, true);
    const rest = data(await call(stdio, 'read_attachment', { path: rel, offset: page.nextOffset, version: page.version }));
    assert.equal(rest.hasMore, false);
    assert.equal(page.content + rest.content, 'Привет & 📄 мир\nКод\tЗначение');
    assert.equal(rest.nextPath, null);
    const viaPath = data(await call(http, 'read_attachment', { path: page.nextPath }));
    assert.deepEqual(viaPath, rest);
    for (const [args, expected] of [
      [{ path: rel, offset: -1 }, /offset must be non-negative/],
      [{ path: rel, offset: 9999 }, /offset_out_of_range/],
      [{ path: rel, version: 'wrong' }, /version must be/],
      [{ path: rel, limit: 9000 }, /limit must be/],
      [{ path: rel, nextOffset: 10 }, /nextOffset/],
      [{ path: page.nextPath, offset: 10 }, /Use nextPath/],
      [{ path: rel + '#offset=10' }, /Invalid nextPath/],
    ]) {
      const error = await call(http, 'read_attachment', args);
      assert.equal(error.isError, true);
      assert.match(error.content[0].text, expected);
    }
    const raw = await call(http, 'read_attachment', { path: rel, format: 'original' });
    assert.equal(raw.content[1].resource.blob, bytes.toString('base64'));
    await writeFile(path.join(vault, rel), 'broken');
    const conflict = await call(http, 'read_attachment', { path: rel, version: page.version });
    assert.match(conflict.content[0].text, /version_conflict/);
    assert.match((await call(http, 'read_attachment', { path: page.nextPath })).content[0].text, /version_conflict/);
    const invalid = await call(stdio, 'read_attachment', { path: rel });
    assert.ok(invalid.isError);
    assert.match(invalid.content[0].text, /invalid_docx/);
  });
  await t.test('transfer a binary file locally without exposing local paths over HTTP', async () => {
    const transferDir = path.join(root, 'transfer');
    const local = await connectStdio(transferDir);
    const filename = 'Схема.bin';
    const rel = 'Работа/' + filename;
    const original = Buffer.from([0, 1, 255, 0, 2]);
    const created = data(await call(http, 'write_attachment', {
      path: rel, encoding: 'base64', content: original.toString('base64'), base_version: '',
    }));
    const response = await call(stdio, 'read_attachment', { path: rel });
    assert.equal(response.content[1].resource.blob, original.toString('base64'));
    const saved = data(await call(local, 'download_attachment', { path: rel }));
    assert.equal(saved.version, created.version);
    assert.deepEqual(await readFile(saved.localPath), original);
    assert.equal((await call(local, 'download_attachment', { path: rel })).isError, true);
    const changed = Buffer.from([255, 0, 123]);
    await writeFile(saved.localPath, changed);
    const upload = { path: rel, filename, base_version: saved.version };
    assert.equal((await call(local, 'upload_attachment', { ...upload, filename: '../outside' })).isError, true);
    assert.equal((await call(http, 'upload_attachment', upload)).isError, true);
    assert.equal((await call(local, 'upload_attachment', upload)).isError, undefined);
    assert.deepEqual(await readFile(path.join(vault, rel)), changed);
    assert.equal((await call(local, 'upload_attachment', upload)).isError, true);
  });
  await call(http, 'edit_note', { path: note, find: 'original', replace: 'updated', base_version: read.version });
  const conflict = await call(stdio, 'write_note', { path: note, content: 'clobber', base_version: read.version });
  assert.equal(conflict.isError, true);
  assert.match(conflict.content[0].text, /version_conflict/);
  await Promise.all([call(http, 'append_note', { path: note, content: 'one' }), call(stdio, 'append_note', { path: note, content: 'two' })]);
  const denied = await call(readonly, 'delete_note', { path: note });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /403/);
  assert.match(await readFile(path.join(vault, note), 'utf8'), /updated\none\ntwo|updated\ntwo\none/);
  for (const client of [http, stdio]) {
    assert.ok(data(await call(client, 'list_notes')).notes.includes(note));
    assert.equal(data(await call(client, 'grep_note', { path: note, q: 'updated' })).count, 1);
    assert.ok(Array.isArray(data(await call(client, 'search_notes', { query: 'Marker' })).hits));
    assert.ok(data(await call(client, 'get_backlinks', { path: note })));
    assert.ok(data(await call(client, 'list_tags')));
    assert.equal((await call(client, 'read_note', { path: '../outside.md' })).isError, true);
  }
  assert.ok(!(await call(http, 'delete_note', { path: note })).isError);
  assert.equal((await call(stdio, 'read_note', { path: note })).isError, true);
  assert.equal((await fetch(`${base}/api/keys/${ro.record.id}`, { method: 'DELETE', headers: { cookie } })).status, 200);
  await assert.rejects(() => call(readonly, 'list_tags'), error => error.code === 401);
});
