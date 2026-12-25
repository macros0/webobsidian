import { Unzip, UnzipInflate } from 'fflate';
import { SaxesParser } from 'saxes';
import { AgentApiError } from './errors.js';

const wordNamespaces = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);
const maxXmlBytes = 8 * 1024 * 1024;

/** Stream only the main document part. Never extract media, resolve links or load external XML. */
export function extractDocxText(bytes: Buffer): string {
  const parser = new SaxesParser({ xmlns: true });
  const parts: string[] = [];
  let body = false;
  let inText = false;
  let inCell = false;
  let size = 0;
  let completed = false;
  parser.on('doctype', () => { throw new Error('DOCTYPE forbidden'); });
  parser.on('opentag', tag => {
    if (!wordNamespaces.has(tag.uri)) return;
    if (tag.local === 'body') body = true;
    if (!body) return;
    if (tag.local === 't') inText = true;
    if (tag.local === 'tc') inCell = true;
    if (tag.local === 'tab') parts.push('\t');
    if (tag.local === 'br' || tag.local === 'cr') parts.push('\n');
  });
  parser.on('text', text => { if (inText) parts.push(text); });
  parser.on('closetag', tag => {
    if (!wordNamespaces.has(tag.uri) || !body) return;
    if (tag.local === 't') inText = false;
    if (tag.local === 'p') parts.push('\n');
    if (tag.local === 'tc' && inCell) {
      if (parts.at(-1) === '\n') parts.pop();
      parts.push('\t');
      inCell = false;
    }
    if (tag.local === 'tr') {
      if (parts.at(-1) === '\t') parts.pop();
      parts.push('\n');
    }
    if (tag.local === 'body') body = false;
  });
  const archive = new Unzip(file => {
    if (file.name !== 'word/document.xml') return;
    if (completed) throw new Error('Duplicate document');
    const decoder = new TextDecoder('utf-8', { fatal: true });
    file.ondata = (error, chunk, final) => {
      if (error) throw error;
      size += chunk.length;
      if (size > maxXmlBytes) throw new AgentApiError(413, 'docx_xml_too_large');
      parser.write(decoder.decode(chunk, { stream: !final }));
      if (final) {
        parser.close();
        completed = true;
      }
    };
    file.start();
  });
  archive.register(UnzipInflate);
  try {
    // Bound the amount an inflater can emit before the next size check.
    for (let i = 0; i < bytes.length; i += 4096) {
      archive.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length);
    }
    if (!completed) throw new Error('Missing document');
  } catch (error) {
    if (error instanceof AgentApiError) throw error;
    throw new AgentApiError(422, 'invalid_docx');
  }
  const text = parts.join('').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new AgentApiError(422, 'docx_has_no_readable_text');
  return text;
}

export function documentPage(text: string, offset: number, limit: number) {
  const chars = Array.from(text);
  const totalChars = chars.length;
  if (offset > totalChars) throw new AgentApiError(400, `offset_out_of_range: offset must be between 0 and ${totalChars}`);
  let end = Math.min(offset + limit, totalChars);
  if (end < totalChars) {
    const boundary = chars.lastIndexOf('\n', end - 1);
    if (boundary >= offset + limit / 2) end = boundary + 1;
  }
  return {
    content: chars.slice(offset, end).join(''), totalChars, offset,
    hasMore: end < totalChars, nextOffset: end < totalChars ? end : null,
  };
}
