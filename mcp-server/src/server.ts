import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { AgentApiError } from './errors.js';
import { documentPage, extractDocxText } from './docx.js';
import { downloadAttachment, uploadAttachment } from './localTransfer.js';
import type { AgentApi } from './types.js';
export type { AgentApi } from './types.js';

export function createMcpServer(agentApi: AgentApi, transferDir?: string): McpServer {
  const server = new McpServer({ name: 'webobsidian', version: '0.1.0' });

  function ok(data: unknown) {
    return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
  }

  function fail(err: unknown) {
    const text = err instanceof AgentApiError ? (err.message.includes(String(err.status)) ? err.message : `${err.status}: ${err.message}`) : err instanceof Error ? err.message : String(err);
    return { content: [{ type: 'text' as const, text }], isError: true };
  }

  const pathArg = z.string().min(1).describe('Vault-relative path, e.g. "Notes/Ideas.md"');
  const attachmentPath = z.string().min(1).describe('Exact vault-relative attachment path, e.g. "Notes/attachments/report.csv"');
  const version = z.string().regex(/^[a-f0-9]{16}$/);
  const writeVersion = z.union([z.literal(''), version]).describe('Use "" to create only, or the version from read_attachment to replace');
  const sourcePath = z.string().min(1).optional().describe('For a new file, use the attachment folder configured for this note. Pass only a filename as path.');

  server.registerTool(
    'list_attachments',
    {
      title: 'Find attachments',
      description: 'Find files by filename anywhere in the vault, excluding Markdown, Canvas and hidden files. Use the exact returned path for subsequent calls.',
      inputSchema: {
        query: z.string().optional().describe('Case-insensitive substring of the filename'),
        folder: z.string().optional().describe('Limit results to a vault-relative subtree'),
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
    },
    async args => {
      try {
        return ok(await agentApi.listAttachments(args));
      } catch (err) {
        return fail(err);
      }
    },
  );

  const readArgs = z.strictObject({
    path: attachmentPath.describe('Exact vault-relative filename or the nextPath returned by a previous DOCX read.'),
    offset: z.number({ error: 'offset must be a non-negative integer' }).int('offset must be an integer')
      .min(0, 'offset must be non-negative').optional().describe('DOCX character offset, default 0. Use the previous nextOffset.'),
    limit: z.number({ error: 'limit must be an integer between 1 and 8000' }).int('limit must be an integer')
      .min(1, 'limit must be at least 1').max(8000, 'limit must be at most 8000').optional().describe('DOCX characters per call, default 4000'),
    version: z.string().regex(/^[a-f0-9]{16}$/, 'version must be the 16-character value returned by read_attachment')
      .optional().describe('Version from the first page to detect changes while reading'),
    format: z.enum(['auto', 'original']).optional().describe('Use original only for raw binary transfer, not to read DOCX text'),
  });
  server.registerTool(
    'read_attachment',
    {
      title: 'Read attachment',
      description: 'Read an attachment up to 10 MiB. DOCX returns text. While hasMore is true, call read_attachment again with path set to the exact nextPath from the previous result. Alternatively use the original path, offset=nextOffset and version. Other files return UTF-8 text, images or binary resources.',
      inputSchema: readArgs,
    },
    async args => {
      try {
        let { path, offset, version } = args;
        const { limit = 4000, format } = args;
        // Some connectors expose only the original path parameter. Keep the continuation
        // self-contained and strip it before the normal vault path and permission checks.
        const continuation = /^(.*\.docx)#offset=([0-9]+)&version=([a-f0-9]{16})$/i.exec(path);
        if (continuation) {
          if (offset !== undefined || version !== undefined || format === 'original') {
            throw new AgentApiError(400, 'Use nextPath as path without offset, version or format=original');
          }
          path = continuation[1];
          offset = Number(continuation[2]);
          version = continuation[3];
          if (!Number.isSafeInteger(offset)) throw new AgentApiError(400, 'Invalid offset in nextPath');
        } else if (/\.docx#offset=/i.test(path)) {
          throw new AgentApiError(400, 'Invalid nextPath. Copy nextPath from the preceding response without changes');
        }
        if ((offset !== undefined || args.limit !== undefined) && (!/\.docx$/i.test(path) || format === 'original')) {
          throw new AgentApiError(400, 'offset and limit are supported only for DOCX text');
        }
        const file = await agentApi.readAttachment(path);
        if (version && version !== file.version) {
          throw new AgentApiError(409, 'version_conflict: file changed. Restart with the original path only');
        }
        if (file.encoding === 'utf8') return ok(file);
        const { content, ...info } = file;
        if (format !== 'original' && /\.docx$/i.test(path)) {
          const text = extractDocxText(Buffer.from(content, 'base64'));
          const page = documentPage(text, offset ?? 0, limit);
          const nextPath = page.hasMore ? `${path}#offset=${page.nextOffset}&version=${file.version}` : null;
          return ok({ ...info, format: 'text', ...page, nextPath });
        }
        const { mimeType } = info;
        const media = /^image\/(png|jpeg|gif|webp)$/.test(mimeType)
          ? { type: 'image' as const, data: content, mimeType }
          : { type: 'resource' as const, resource: {
            uri: 'webobsidian://vault/' + path.split('/').map(encodeURIComponent).join('/'),
            mimeType, blob: content,
          } };
        return { content: [...ok(info).content, media] };
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'write_attachment',
    {
      title: 'Create or replace attachment',
      description: 'Write a complete UTF-8 or base64-encoded file up to 10 MiB. Replacing a file requires its current version. For local binary files use upload_attachment if available.',
      inputSchema: {
        path: attachmentPath,
        content: z.string(),
        encoding: z.enum(['utf8', 'base64']),
        base_version: writeVersion,
        source_path: sourcePath,
      },
    },
    async ({ path, content, encoding, base_version, source_path }) => {
      try {
        return ok(await agentApi.writeAttachment(path, {
          content, encoding, baseVersion: base_version, sourcePath: source_path,
        }));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'edit_attachment',
    {
      title: 'Edit a text attachment',
      description: 'Replace literal text in a UTF-8 attachment using its version from read_attachment. Multiple matches require replace_all or more context.',
      inputSchema: {
        path: attachmentPath,
        find: z.string().min(1),
        replace: z.string(),
        replace_all: z.boolean().optional(),
        base_version: version,
      },
    },
    async ({ path, find, replace, replace_all, base_version }) => {
      try {
        return ok(await agentApi.editAttachment(path, { find, replace, replaceAll: replace_all, baseVersion: base_version }));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'list_notes',
    {
      title: 'List notes',
      description:
        'List markdown notes in the vault. Default order is most recently modified first; use folder to narrow to a subtree.',
      inputSchema: {
        offset: z.number().int().min(0).optional().describe('Pagination offset (default 0)'),
        limit: z.number().int().min(1).max(500).optional().describe('Max notes to return (default 100, max 500)'),
        folder: z.string().optional().describe('Only notes under this vault-relative folder'),
        sort: z.enum(['modified', 'created', 'name']).optional().describe('Sort key (default modified)'),
        order: z.enum(['asc', 'desc']).optional().describe('Sort direction (default desc, asc for name)'),
      },
    },
    async ({ offset, limit, folder, sort, order }) => {
      try {
        return ok(await agentApi.listNotes({ offset, limit, folder, sort, order }));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'read_note',
    {
      title: 'Read note',
      description:
        'Read a note with parsed frontmatter/tags/links plus its content version. For a long note, page it with offset/limit (lines) — the response reports totalLines and hasMore.',
      inputSchema: {
        path: pathArg,
        offset: z.number().int().min(0).optional().describe('First line to return (0-based, default 0)'),
        limit: z.number().int().min(1).max(2000).optional().describe('How many lines to return (default: the whole note)'),
      },
    },
    async ({ path, offset, limit }) => {
      try {
        return ok(await agentApi.readNote(path, { offset, limit }));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'write_note',
    {
      title: 'Write note',
      description:
        'Create or overwrite a note. Pass base_version (from read_note) to write safely against a concurrent edit; the call fails with 409 instead of clobbering. Use "" to require that the note does not exist yet.',
      inputSchema: {
        path: pathArg,
        content: z.string().describe('Full markdown content to write'),
        base_version: z.string().optional().describe('Version returned by read_note ("" = note must not exist)'),
      },
    },
    async ({ path, content, base_version }) => {
      try {
        return ok(await agentApi.writeNote(path, content, base_version));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'append_note',
    {
      title: 'Append to note',
      description: 'Append text to a note (creates it if missing).',
      inputSchema: {
        path: pathArg,
        content: z.string().describe('Text to append'),
      },
    },
    async ({ path, content }) => {
      try {
        return ok(await agentApi.appendNote(path, content));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'edit_note',
    {
      title: 'Edit note (find/replace)',
      description:
        'Atomically replace a literal string in a note — no need to read and rewrite the whole file. If the string occurs more than once the call fails with the occurrence count, so pass more context or replace_all: true.',
      inputSchema: {
        path: pathArg,
        find: z.string().min(1).describe('Literal text to find (no regex)'),
        replace: z.string().describe('Literal replacement (empty = delete the match)'),
        replace_all: z.boolean().optional().describe('Replace every occurrence instead of failing on ambiguity'),
        base_version: z.string().optional().describe('Version from read_note, to also guard against concurrent edits'),
      },
    },
    async ({ path, find, replace, replace_all, base_version }) => {
      try {
        return ok(await agentApi.editNote(path, find, replace, { replaceAll: replace_all, baseVersion: base_version }));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'grep_note',
    {
      title: 'Grep inside a note',
      description:
        'Every literal occurrence of a string in one note, with 1-based line numbers and optional surrounding lines. Use it to locate the exact context for edit_note.',
      inputSchema: {
        path: pathArg,
        q: z.string().min(1).describe('Literal text to find'),
        case_sensitive: z.boolean().optional().describe('Match case (default false)'),
        limit: z.number().int().min(1).max(100).optional().describe('Max matching lines (default 20)'),
        context: z.number().int().min(0).max(5).optional().describe('Include this many neighbouring lines'),
      },
    },
    async ({ path, q, case_sensitive, limit, context }) => {
      try {
        return ok(await agentApi.grepNote(path, q, { caseSensitive: case_sensitive, limit, context }));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'delete_note',
    {
      title: 'Delete note',
      description: 'Move a note to the vault trash (recoverable, per the vault deleteMode).',
      inputSchema: { path: pathArg },
    },
    async ({ path }) => {
      try {
        return ok(await agentApi.deleteNote(path));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'search_notes',
    {
      title: 'Search notes',
      description:
        'Full-text search across the vault. Supports fielded queries like "tag:idea", "path:Notes/", "title:Foo".',
      inputSchema: {
        query: z.string().min(1).describe('Search query'),
        limit: z.number().int().min(1).max(100).optional().describe('Max results (default 20, max 100)'),
      },
    },
    async ({ query, limit }) => {
      try {
        return ok(await agentApi.search(query, limit));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'get_backlinks',
    {
      title: 'Get backlinks',
      description: 'List notes that link to the given vault-relative path.',
      inputSchema: { path: pathArg },
    },
    async ({ path }) => {
      try {
        return ok(await agentApi.backlinks(path));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'list_tags',
    {
      title: 'List tags',
      description: 'List all tags used across the vault, with note counts.',
      inputSchema: {},
    },
    async () => {
      try {
        return ok(await agentApi.tags());
      } catch (err) {
        return fail(err);
      }
    },
  );

  if (transferDir) {
    const filename = z.string().min(1).describe('File name only, within the configured local transfer directory');
    server.registerTool(
      'download_attachment',
      {
        title: 'Download attachment for local editing',
        description: 'Save a vault attachment as a new local file in the transfer directory. Returns the local path and version for upload_attachment. Existing local files are never overwritten.',
        inputSchema: { path: attachmentPath, filename: filename.optional() },
      },
      async ({ path, filename }) => {
        try {
          return ok(await downloadAttachment(agentApi, transferDir, path, filename));
        } catch (err) {
          return fail(err);
        }
      },
    );
    server.registerTool(
      'upload_attachment',
      {
        title: 'Upload a local file',
        description: 'Upload a file from the local transfer directory. Use the version returned by download_attachment to replace the original or "" for a new file.',
        inputSchema: { path: attachmentPath, filename, base_version: writeVersion, source_path: sourcePath },
      },
      async ({ path, filename, base_version, source_path }) => {
        try {
          return ok(await uploadAttachment(agentApi, transferDir, filename, path, base_version, source_path));
        } catch (err) {
          return fail(err);
        }
      },
    );
  }
  return server;
}
