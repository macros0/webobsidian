import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AttachmentEdit, AttachmentListOptions, AttachmentRead, AttachmentWrite } from '@webobsidian/mcp-server/types';
import * as vault from './vault.js';
import { reject } from './agentErrors.js';
import { decodeUtf8Text, MAX_CODE_FILE_BYTES } from './codeFileReader.js';
import { indexedFilePaths } from './fileindex.js';
import { indexing } from './indexing/coordinator.js';
import { isIndexable, isVisiblePath, scanInventory } from './indexing/inventory.js';
import { mimeFor } from './mime.js';
import { applyEdit } from './noteedit.js';
import { checkVersion, contentVersion } from './noteversion.js';

const maxBytes = MAX_CODE_FILE_BYTES;
const documentTypes = new Map([
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['.doc', 'application/msword'],
  ['.xls', 'application/vnd.ms-excel'],
  ['.ppt', 'application/vnd.ms-powerpoint'],
  ['.zip', 'application/zip'],
]);
const version = z.string().regex(/^[a-f0-9]{16}$/);
const writeInput = z.object({
  content: z.string(),
  encoding: z.enum(['utf8', 'base64']),
  baseVersion: z.union([version, z.literal('')]),
  sourcePath: z.string().optional(),
});
const editInput = z.object({
  find: z.string().min(1),
  replace: z.string(),
  replaceAll: z.boolean().optional(),
  baseVersion: version,
});

function visible(rel: string, trash: string): boolean {
  const lower = rel.toLowerCase();
  return isVisiblePath(lower) && !/[\\:\x00-\x1f]/.test(rel)
    && !rel.split('/').some(segment => /[. ]$/.test(segment))
    && lower !== trash && !lower.startsWith(trash + '/');
}

async function validatePath(rel: string, source = false): Promise<string> {
  const settings = await vault.getVaultSettings();
  const trash = settings.trash.toLowerCase().replace(/\/+$/, '');
  if (typeof rel !== 'string' || !visible(rel, trash) || (!source && isIndexable(rel))) {
    reject(400, 'invalid_attachment_path');
  }
  // Apply the same rules to a symlink target, including the parent of a new file.
  return vault.resolveInVault(rel, target => {
    if (!visible(target, trash) || (!source && isIndexable(target))) {
      reject(400, 'invalid_attachment_path');
    }
  });
}

function checkSize(size: number) {
  if (size > maxBytes) reject(413, 'attachment_too_large');
}

async function readBytes(rel: string): Promise<Buffer | null> {
  const abs = await validatePath(rel);
  const stat = await fs.stat(abs).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!stat) return null;
  if (!stat.isFile()) reject(400, 'not_a_file');
  checkSize(stat.size);
  const bytes = await vault.readBufferAt(abs, maxBytes);
  if (!bytes) reject(413, 'attachment_too_large');
  return bytes;
}

function decodeInput(input: AttachmentWrite): Buffer {
  if (input.encoding === 'utf8') {
    checkSize(Buffer.byteLength(input.content));
    const bytes = Buffer.from(input.content, 'utf8');
    if (decodeUtf8Text(bytes) !== input.content) reject(400, 'invalid_text');
    return bytes;
  }
  if (input.content.length > Math.ceil(maxBytes / 3) * 4) reject(413, 'attachment_too_large');
  const bytes = Buffer.from(input.content, 'base64');
  if (bytes.toString('base64') !== input.content) reject(400, 'invalid_base64');
  checkSize(bytes.length);
  return bytes;
}

function metadata(rel: string, bytes: Buffer) {
  const mimeType = documentTypes.get(path.extname(rel).toLowerCase()) ?? mimeFor(rel);
  return { path: rel, size: bytes.length, version: contentVersion(bytes), mimeType };
}

function textContent(mimeType: string, bytes: Buffer) {
  return mimeType === 'application/octet-stream' || mimeType === 'image/svg+xml' ? decodeUtf8Text(bytes) : null;
}

function checkBase(current: Buffer | null, baseVersion: string) {
  const check = checkVersion(current, baseVersion);
  if (!check.ok) reject(409, 'version_conflict', { currentVersion: check.currentVersion });
}

async function save(rel: string, bytes: Buffer, createOnly: boolean) {
  try {
    await vault.writeAttachmentBytes(rel, bytes, createOnly);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') reject(409, 'version_conflict');
    throw error;
  }
  indexing.notify({ root: await vault.getVaultRoot(), paths: [rel], source: 'agent' });
  return { ok: true as const, ...metadata(rel, bytes) };
}

export const attachmentOperations = {
  async listAttachments(opts: AttachmentListOptions = {}) {
    const { folder = '', query = '', offset = 0, limit = 100 } = opts;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 500) {
      reject(400, 'invalid_pagination');
    }
    const settings = await vault.getVaultSettings();
    const trash = settings.trash.toLowerCase().replace(/\/+$/, '');
    const prefix = folder.replace(/\/+$/, '');
    if (prefix && !visible(prefix, trash)) reject(400, 'invalid_attachment_path');
    indexing.assertReady();
    const paths = indexing.isStarted ? indexedFilePaths()
      : [...(await scanInventory(settings.path, settings.allowedRoots)).files.keys()];
    const term = query.toLowerCase();
    const matches = paths.filter(rel => visible(rel, trash) && !isIndexable(rel)
      && (!prefix || rel.startsWith(prefix + '/')) && path.posix.basename(rel).toLowerCase().includes(term));
    matches.sort();
    return { total: matches.length, offset, limit, attachments: matches.slice(offset, offset + limit) };
  },

  async readAttachment(rel: string): Promise<AttachmentRead> {
    const bytes = await readBytes(rel);
    if (!bytes) reject(404, 'Not found');
    const info = metadata(rel, bytes);
    const text = textContent(info.mimeType, bytes);
    if (text !== null) return { ...info, mimeType: 'text/plain', encoding: 'utf8', content: text };
    return { ...info, encoding: 'base64', content: bytes.toString('base64') };
  },

  async writeAttachment(rel: string, input: AttachmentWrite) {
    if (!writeInput.safeParse(input).success) reject(400, 'invalid_body');
    const bytes = decodeInput(input);
    return vault.withVaultMutation(async () => {
      const { sourcePath, baseVersion } = input;
      if (sourcePath !== undefined) {
        if (rel.includes('/') || baseVersion !== '' || !visible(rel, '')) reject(400, 'expected_new_filename');
        await validatePath(sourcePath, true);
        rel = path.posix.join(await vault.resolveAttachmentDir(sourcePath), rel);
      }
      const current = await readBytes(rel);
      checkBase(current, baseVersion);
      const result = await save(rel, bytes, current === null);
      return sourcePath === undefined ? result : { ...result, relativePath: vault.attachmentRelativeUrl(rel, sourcePath) };
    });
  },

  async editAttachment(rel: string, input: AttachmentEdit) {
    if (!editInput.safeParse(input).success) reject(400, 'invalid_body');
    return vault.withVaultMutation(async () => {
      const current = await readBytes(rel);
      checkBase(current, input.baseVersion);
      if (!current) reject(404, 'Not found');
      const text = textContent(metadata(rel, current).mimeType, current);
      if (text === null) reject(415, 'not_utf8_text');
      const edit = applyEdit(text, input.find, input.replace, input.replaceAll === true, maxBytes);
      if ('error' in edit) reject(409, edit.error, { count: edit.count });
      const bytes = decodeInput({ content: edit.content, encoding: 'utf8', baseVersion: input.baseVersion });
      return { ...await save(rel, bytes, false), replaced: edit.replaced };
    });
  },
};
