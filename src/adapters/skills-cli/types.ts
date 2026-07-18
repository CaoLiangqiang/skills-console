import type {Scope} from '../../domain/types.js';

export type OperationKind = 'preview' | 'install' | 'update' | 'remove' | 'repair';

export interface SkillsCliRuntime {
  executable: string;
  prefixArgs: string[];
  displayPrefix: string[];
  environment: Record<string, string>;
  version: string;
}

export interface SkillsCommandPlan {
  kind: OperationKind;
  executable: string;
  args: string[];
  cwd: string;
  environment: Record<string, string>;
  displayCommand: string;
  mutatesFilesystem: boolean;
  skillNames: string[];
  agentIds: string[];
  scope: Scope | undefined;
  source: string | undefined;
  requestedMode: 'symlink' | 'copy' | undefined;
}

export interface InstallRequest {
  source: string;
  skillNames: string[];
  agentIds: string[];
  scope: Scope;
  mode: 'symlink' | 'copy';
  cwd: string;
}

export interface UpdateRequest {
  source: string;
  skillNames: string[];
  agentIds: string[];
  scope: Scope;
  mode: 'symlink' | 'copy';
  cwd: string;
}

export interface RemoveRequest {
  skillNames: string[];
  agentIds: string[];
  scope: Scope;
  cwd: string;
}

export interface CommandOutput {
  stream: 'stdout' | 'stderr';
  text: string;
}

export interface CommandExecution {
  exitCode: number;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface SourceSkill {
  name: string;
  description: string;
}
