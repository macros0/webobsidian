import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AgentApi } from './types.js';
import { AgentApiError } from './errors.js';

function localPath(directory: string, name: string) {
  if (!path.isAbsolute(directory)) throw new Error('WEBOBSIDIAN_TRANSFER_DIR must be absolute');
  if (!name || name.startsWith('.') || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name)
    || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new Error('Expected a local filename without directory components');
  }
  return path.join(directory, name);
}

export async function downloadAttachment(api: AgentApi, directory: string, rel: string, filename = path.posix.basename(rel)) {
  const destination = localPath(directory, filename);
  const { content, encoding, ...info } = await api.readAttachment(rel);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const handle = await fs.open(destination, 'wx', 0o600);
  try {
    await handle.writeFile(Buffer.from(content, encoding));
  } catch (error) {
    await handle.close();
    await fs.unlink(destination);
    throw error;
  }
  await handle.close();
  return { ...info, localPath: destination, filename };
}

export async function uploadAttachment(
  api: AgentApi, directory: string, filename: string, rel: string, baseVersion: string, sourcePath?: string,
) {
  const file = localPath(directory, filename);
  const stat = await fs.lstat(file);
  if (!stat.isFile()) throw new Error('Expected a regular local file');
  if (stat.size > 10 * 1024 * 1024) throw new AgentApiError(413, 'attachment_too_large');
  const bytes = await fs.readFile(file);
  return api.writeAttachment(rel, { content: bytes.toString('base64'), encoding: 'base64', baseVersion, sourcePath });
}
