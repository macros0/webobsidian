# @webobsidian/mcp-server

An [MCP](https://modelcontextprotocol.io) server that wraps WebObsidian's [Agent API](../docs/AGENT_API.md)
(`/api/v1`) so any MCP host (Claude Desktop, Claude Code, Codex, Hermes, …) can read, write and
search a vault as tools — no custom skill, no hand-written REST calls.

The stdio client forwards tool calls to your WebObsidian instance and can transfer files through
an optional local directory.

> Adopted from the fork [`Absenthome/webobsidian`](https://github.com/Absenthome/webobsidian)
> (`mcp-server/`), extended with the read-modify-write surface this fork added to the Agent API
> (segmented reads, content versions, atomic find/replace, per-note grep). See
> [`docs/UPSTREAM_PR_MERGES.md`](../docs/UPSTREAM_PR_MERGES.md) → "Adopted from other forks".

## Setup

1. Start WebObsidian (locally or self-hosted) and create an API key in **Settings → API Keys**
   with the scopes you need (`read` / `write` / `search`).
2. Build it: `npm run build` from the repo root (or `npm --workspace mcp-server run build`).
3. Register it with your MCP host, pointing at `mcp-server/dist/index.js` and passing the two
   environment variables:

```jsonc
// Claude Desktop's claude_desktop_config.json / Claude Code's mcpServers config
{
  "mcpServers": {
    "webobsidian": {
      "command": "node",
      "args": ["/absolute/path/to/webobsidian/mcp-server/dist/index.js"],
      "env": {
        "WEBOBSIDIAN_BASE_URL": "http://localhost:8787",
        "WEBOBSIDIAN_API_KEY": "wok_your_key_here"
      }
    }
  }
}
```

Or with a CLI:

```bash
claude mcp add webobsidian \
  --env WEBOBSIDIAN_BASE_URL=http://localhost:8787 \
  --env WEBOBSIDIAN_API_KEY=wok_your_key_here \
  -- node /absolute/path/to/webobsidian/mcp-server/dist/index.js
```

| Env var | Default | Required |
|---|---|---|
| `WEBOBSIDIAN_BASE_URL` | `http://localhost:8787` | no |
| `WEBOBSIDIAN_API_KEY` | – | **yes** (the process exits with a message on stderr if unset) |
| `WEBOBSIDIAN_TRANSFER_DIR` | disabled | Optional absolute path to a dedicated local directory shared with the agent |

## Tools

| Tool | Agent API endpoint | Scope |
|---|---|---|
| `list_notes` (`offset`, `limit`, `folder`, `sort`, `order`) | `GET /api/v1/notes` | read |
| `read_note` (`path`, `offset`, `limit`) → content + `version` + `totalLines` + `hasMore` | `GET /api/v1/notes/{path}` | read |
| `write_note` (`path`, `content`, `base_version`) | `PUT /api/v1/notes/{path}` | write |
| `append_note` (`path`, `content`) | `PATCH /api/v1/notes/{path}` | write |
| `edit_note` (`path`, `find`, `replace`, `replace_all`, `base_version`) | `PATCH /api/v1/notes/{path}` | write |
| `grep_note` (`path`, `q`, `case_sensitive`, `limit`, `context`) | `GET /api/v1/note-matches` | read |
| `delete_note` (`path`) | `DELETE /api/v1/notes/{path}` | write |
| `search_notes` (`query`, `limit`) | `GET /api/v1/search` | search |
| `get_backlinks` (`path`) | `GET /api/v1/backlinks` | read |
| `list_tags` | `GET /api/v1/tags` | read |
| `list_attachments` (`query`, `folder`, `offset`, `limit`) | `GET /api/v1/attachments` | read |
| `read_attachment` (`path`) | `GET /api/v1/attachment` | read |
| `write_attachment` (`path`, `encoding`, `content`, `base_version`, `source_path`) | `PUT /api/v1/attachment` | write |
| `edit_attachment` (`path`, `find`, `replace`, `base_version`, `replace_all`) | `PATCH /api/v1/attachment` | write |
| `download_attachment` (`path`, `filename`) · local stdio only | `GET /api/v1/attachment` | read |
| `upload_attachment` (`path`, `filename`, `base_version`, `source_path`) · local stdio only | `PUT /api/v1/attachment` | write |

**Editing safely.** `read_note` returns a `version`; pass it back as `base_version` to `write_note`
or `edit_note` and a concurrent change turns into an error (`409 version_conflict`) instead of a
silent clobber. `base_version: ""` means "this note must not exist yet". `edit_note` does a literal
find/replace in place — if `find` matches more than once the tool returns the occurrence count so
the model adds context or sets `replace_all: true`. `grep_note` gives the line numbers to build
that exact `find` from.

## Working with attachments

For example, ask the agent to find `report.csv`, check the totals and correct the wrong row.
It can use `list_attachments` with `query: "report.csv"`, then call `read_attachment` with an
exact path and pass the returned version to `edit_attachment`. If multiple files match, use a
folder or full path to select the intended file. The file limit is 10 MiB.

For DOCX, `read_attachment` returns the main document text with tab-separated table cells.
The first call needs just `path`. While `hasMore` is true, pass the previous `nextPath` verbatim
as the only `path` argument. It includes the offset and version, so this also works with clients
that expose only `path`. Alternatively, pass the original path, `offset` set to the previous
`nextOffset` and the initial `version` to detect edits. The default `limit` is 4000
Unicode characters (maximum 8000). Join the returned `content` strings directly. Images,
headers and footers are outside the extracted body. For byte-exact transfer use
`download_attachment` or explicitly request `format: "original"` for a binary resource.

The read tool returns UTF-8 text, an image block for PNG, JPEG, GIF or WebP, or an embedded
resource for other binary files. The host needs support for the format to inspect its contents.
`write_attachment` accepts `encoding: "utf8"` or `"base64"`. To create a file, pass
`base_version: ""`. To place it in a note's configured attachment directory, pass just the
filename as `path` and the note path as `source_path`. The returned `relativePath` can be used
in a Markdown link. Replacements require the current version.

For a DOCX or other binary file, set `WEBOBSIDIAN_TRANSFER_DIR` in the stdio process environment
to a dedicated absolute path on the agent's machine, for example `C:\Work\WebObsidianTransfer`.
Restart the MCP process to register the two local tools. Only simple filenames are accepted
in that directory. The agent can then:

1. Call `download_attachment` with the vault path. The optional `filename` defaults to the
   original basename. If the local file already exists, choose another name.
2. Open and edit the returned `localPath` with the appropriate local application or tool.
3. Call `upload_attachment` with the local `filename`, original vault `path`, and the download's
   `version` as `base_version`. For a separate copy, use a new vault path and `base_version: ""`.

The HTTP MCP endpoint exposes only vault operations. See [Agent API](../docs/AGENT_API.md#attachments).

API errors (missing scope, 404, conflict, rate limit) come back as MCP tool errors carrying the
original Agent API message — nothing is retried or swallowed.

## Dev

```bash
npm --workspace mcp-server run dev        # run with tsx, no build step
npm --workspace mcp-server run typecheck
npm --workspace mcp-server run build
npm --workspace mcp-server test           # e2e: spawns the built server against a running instance
```

`npm --workspace mcp-server test` needs `WEBOBSIDIAN_BASE_URL` and `WEBOBSIDIAN_API_KEY` and skips
itself without them; `scripts/smoke-test.sh` boots a throwaway instance, mints a key and runs it.

## Remote transport

The main WebObsidian server exposes the 14 shared vault tools over stateless Streamable HTTP at `/mcp` when enabled. Remote HTTP is disabled by default. See [HTTPS setup, Perplexity Pro example and validation status](../docs/MCP_REMOTE.md). Library consumers can import `createMcpServer` from `@webobsidian/mcp-server/server` without starting stdio or reading credentials.
