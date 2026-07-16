import type {OperationKind, SkillsCommandPlan} from '../adapters/skills-cli/types.js';
import type {LinkKind, Scope} from './types.js';

export interface BackupEntry {
  id: string;
  skillName: string;
  originalPath: string;
  realPath: string;
  backupRelativePath: string;
  linkKind: LinkKind;
  linkTarget: string | undefined;
  scope: Scope;
}

export interface OperationSnapshot {
  schemaVersion: 1;
  id: string;
  operationKind: Exclude<OperationKind, 'preview'>;
  createdAt: string;
  restoredAt: string | undefined;
  directory: string;
  allowedRoots: string[];
  entries: BackupEntry[];
  createdPaths: string[];
}

export type OperationRecordStatus = 'running' | 'succeeded' | 'failed' | 'restored';

export interface OperationRecord {
  schemaVersion: 1;
  id: string;
  kind: Exclude<OperationKind, 'preview'>;
  status: OperationRecordStatus;
  startedAt: string;
  finishedAt: string | undefined;
  command: string;
  cwd: string;
  skillNames: string[];
  agentIds: string[];
  scope: Scope | undefined;
  snapshotId: string;
  exitCode: number | undefined;
  verificationStatus: 'verified' | 'failed' | 'indeterminate' | undefined;
  verificationMessages: string[];
  logs: string[];
  error: string | undefined;
}

export interface RestoreResult {
  snapshotId: string;
  restoredEntries: number;
  removedCreatedPaths: number;
  fallbacks: string[];
}

export function operationRecordFromPlan(
  id: string,
  snapshotId: string,
  plan: SkillsCommandPlan,
): OperationRecord {
  if (plan.kind === 'preview') {
    throw new Error('Preview commands cannot create operation records.');
  }
  return {
    schemaVersion: 1,
    id,
    kind: plan.kind,
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: undefined,
    command: plan.displayCommand,
    cwd: plan.cwd,
    skillNames: plan.skillNames,
    agentIds: plan.agentIds,
    scope: plan.scope,
    snapshotId,
    exitCode: undefined,
    verificationStatus: undefined,
    verificationMessages: [],
    logs: [],
    error: undefined,
  };
}
