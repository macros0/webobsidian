import { AgentApiError } from '@webobsidian/mcp-server/errors';

/** Shared REST status/body and MCP error text. */
export class AgentOperationError extends AgentApiError {
  constructor(status: number, public readonly body: Record<string, unknown>) {
    const detail = typeof body.currentVersion === 'string' ? ` (current version ${body.currentVersion || '"" (file does not exist)'})`
      : typeof body.count === 'number' ? ` (occurrences: ${body.count})` : '';
    super(status, String(body.error) + detail);
  }
}

export function reject(status: number, error: string, extra: Record<string, unknown> = {}): never {
  throw new AgentOperationError(status, { error, ...extra });
}
