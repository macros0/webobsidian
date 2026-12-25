export interface NoteListOptions {
  offset?: number;
  limit?: number;
  folder?: string;
  sort?: 'modified' | 'created' | 'name';
  order?: 'asc' | 'desc';
}

export interface NoteRead {
  path: string;
  content: string;
  version: string;
  totalLines: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  title: string;
  frontmatter: Record<string, unknown>;
  tags: string[];
  links: string[];
}

export interface AttachmentListOptions {
  folder?: string;
  query?: string;
  offset?: number;
  limit?: number;
}

export interface AttachmentInfo {
  path: string;
  size: number;
  version: string;
  mimeType: string;
}

export type AttachmentRead = AttachmentInfo & (
  | { encoding: 'utf8'; content: string }
  | { encoding: 'base64'; content: string }
);

export interface AttachmentWrite {
  content: string;
  encoding: 'utf8' | 'base64';
  baseVersion: string;
  sourcePath?: string;
}

export interface AttachmentEdit {
  find: string;
  replace: string;
  replaceAll?: boolean;
  baseVersion: string;
}

export type AgentApi = ReturnType<typeof import('./client.js').createAgentApiClient>;
