export interface CodexEnvironment {
  host: string;
  node: string;
  login: string;
  workspaceRoot: string;
  thread?: {
    openedAt: number;
    closedAt?: number;
    model?: string;
    instructions: string[];
    webSearch: string;
  };
  cwd: string;
  provider: string;
  permissions: string;
  approval: string;
  network: boolean;
  shell: Record<string, string>;
  filesystem: Record<string, string>;
}

export interface CodexFileEntry {
  name: string;
  directory: boolean;
  modified: number;
  size: number;
}

export type CodexFileResult =
  | { entries: CodexFileEntry[] }
  | { content: string | null; truncated: boolean };
