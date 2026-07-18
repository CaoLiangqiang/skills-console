import type {OperationKind, SkillsCommandPlan} from '../adapters/skills-cli/types.js';
import type {LinkKind, Scope} from './types.js';

export type FingerprintNodeKind =
  | 'missing'
  | 'file'
  | 'directory'
  | 'symlink'
  | 'special';

export interface FilesystemFingerprint {
  algorithm: 'sha256-tree-v1';
  nodeKind: FingerprintNodeKind;
  digest: string;
  entryCount: number;
  byteCount: number;
  linkTarget?: string;
}

export interface BackupEntryV1 {
  id: string;
  skillName: string;
  originalPath: string;
  realPath: string;
  backupRelativePath: string;
  linkKind: LinkKind;
  linkTarget: string | undefined;
  scope: Scope;
}

export interface OperationSnapshotV1 {
  schemaVersion: 1;
  id: string;
  operationKind: Exclude<OperationKind, 'preview'>;
  createdAt: string;
  restoredAt: string | undefined;
  directory: string;
  allowedRoots: string[];
  entries: BackupEntryV1[];
  createdPaths: string[];
}

export type RestoreRepresentationV2 =
  | {kind: 'absent'}
  | {kind: 'directory'; backupRelativePath: string}
  | {kind: 'file'; backupRelativePath: string}
  | {kind: 'symlink'; linkTarget: string};

export type SnapshotRestoreCapability =
  | 'safe'
  | 'unsupported-special-node'
  | 'unsupported-external-symlink-target'
  | 'unverifiable';

export interface SnapshotTargetV2 {
  id: string;
  skillName?: string;
  scope?: Scope;
  logicalPath: string;
  logicalPaths: string[];
  mutationPath: string;
  allowedRoot: string;
  before: FilesystemFingerprint;
  after?: FilesystemFingerprint;
  restore: RestoreRepresentationV2;
  backupFingerprint?: FilesystemFingerprint;
  restoreCapability: SnapshotRestoreCapability;
  capabilityMessage?: string;
}

export type SnapshotPhase = 'prepared' | 'finalized' | 'incomplete' | 'restored';

export interface OperationSnapshotV2 {
  schemaVersion: 2;
  id: string;
  operationId: string;
  operationKind: Exclude<OperationKind, 'preview'>;
  sequence: number;
  createdAt: string;
  postStateCapturedAt?: string;
  restoredAt?: string;
  phase: SnapshotPhase;
  incompleteReason?: string;
  allowedRoots: string[];
  targets: SnapshotTargetV2[];
  restoreCapability: 'safe' | 'unverifiable' | 'unsupported';
  restoreCapabilityMessages: string[];
}

// Existing schema-v1 documents stay readable, while every new writer uses v2.
export type BackupEntry = BackupEntryV1;
export type OperationSnapshot = OperationSnapshotV2;
export type SupportedOperationSnapshot = OperationSnapshotV1 | OperationSnapshotV2;

export type OperationRecordStatus = 'running' | 'succeeded' | 'failed' | 'restored';

export interface OperationRecordV1 {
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
  snapshotPhase?: SnapshotPhase;
  exitCode: number | undefined;
  verificationStatus: 'verified' | 'failed' | 'indeterminate' | undefined;
  verificationMessages: string[];
  logs: string[];
  error: string | undefined;
  /** Runtime projection; schema-v1 bytes are never rewritten by v2 restore. */
  restoreSafety?: 'verified-v2' | 'legacy-unverified' | 'unavailable';
  restoreSafetyMessage?: string;
}

export type AtomicOperationStatusV2 =
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'interrupted';

export interface HistoryBaseV2 {
  schemaVersion: 2;
  id: string;
  recordType: 'operation' | 'profile-apply' | 'restore';
  sequence: number;
  startedAt: string;
  finishedAt?: string;
}

export interface AtomicOperationRecordV2 extends HistoryBaseV2 {
  recordType: 'operation';
  kind: Exclude<OperationKind, 'preview'>;
  status: AtomicOperationStatusV2;
  command: string;
  cwd: string;
  skillNames: string[];
  agentIds: string[];
  scope?: Scope;
  snapshotId: string;
  snapshotPhase: SnapshotPhase;
  parentBatchId?: string;
  stepId?: string;
  stepIndex?: number;
  affectedPaths: string[];
  mutationObserved: boolean;
  exitCode?: number;
  verificationStatus?: 'verified' | 'failed' | 'indeterminate';
  verificationMessages: string[];
  logs: string[];
  errorCode?: string;
  error?: string;
  /** Runtime projection derived from the linked snapshot and restore records. */
  restoreSafety?: 'verified-v2' | 'legacy-unverified' | 'unavailable';
  restoreSafetyMessage?: string;
}

export type ProfileApplyStepStatus =
  | 'planned'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'not-run';

export interface ProfileApplyStepV2 {
  id: string;
  index: number;
  action: 'install' | 'remove' | 'skip';
  skillName: string;
  scope: Scope;
  agentIds: string[];
  status: ProfileApplyStepStatus;
  reason?: string;
  operationRecordId?: string;
  snapshotId?: string;
  verificationStatus?: 'verified' | 'failed' | 'indeterminate';
  mutationObserved?: boolean;
  errorCode?: string;
  errorMessage?: string;
}

export type ProfileApplyStatusV2 =
  | 'running'
  | 'succeeded'
  | 'completed-with-drift'
  | 'partially-succeeded'
  | 'failed'
  | 'interrupted';

export interface ProfileApplyRecordV2 extends HistoryBaseV2 {
  recordType: 'profile-apply';
  status: ProfileApplyStatusV2;
  profile: {name: string; path: string; digest: string};
  initialDiffDigest: string;
  steps: ProfileApplyStepV2[];
  finalDiffSummary?: Record<string, number>;
}

export type RestoreStatusV2 = 'running' | 'succeeded' | 'failed' | 'partially-restored';

export interface RestoreRecordV2 extends HistoryBaseV2 {
  recordType: 'restore';
  status: RestoreStatusV2;
  restoresRecordIds: string[];
  snapshotIds: string[];
  rescueSnapshotId?: string;
  safety: 'verified-v2';
  restoredPaths: string[];
  conflictPaths: string[];
  errorCode?: string;
  error?: string;
}

// The current command/UI surface still operates on schema-v1 operation
// records. Schema-v2 operation records remain readable through the broader
// SupportedHistoryRecord union without weakening existing status semantics.
export type OperationRecord = OperationRecordV1;
export type HistoryRecordV2 =
  | AtomicOperationRecordV2
  | ProfileApplyRecordV2
  | RestoreRecordV2;
export type SupportedHistoryRecord = OperationRecordV1 | HistoryRecordV2;

export interface MalformedPersistedRecord {
  kind: 'malformed';
  path: string;
  expectedId: string;
  message: string;
}

export interface UnsupportedPersistedRecord {
  kind: 'unsupported';
  path: string;
  expectedId: string;
  schemaVersion: number;
  message: string;
}

export type SnapshotReadResult =
  | {
      kind: 'supported';
      path: string;
      directory: string;
      snapshot: SupportedOperationSnapshot;
    }
  | MalformedPersistedRecord
  | UnsupportedPersistedRecord;

export type HistoryReadResult =
  | {kind: 'supported'; path: string; record: SupportedHistoryRecord}
  | MalformedPersistedRecord
  | UnsupportedPersistedRecord;

export interface RestoreResult {
  snapshotId: string;
  restoredEntries: number;
  removedCreatedPaths: number;
  fallbacks: string[];
  rescueSnapshotId?: string;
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

export function atomicOperationRecordFromPlan(
  id: string,
  sequence: number,
  snapshotId: string,
  affectedPaths: string[],
  plan: SkillsCommandPlan,
): AtomicOperationRecordV2 {
  if (plan.kind === 'preview') {
    throw new Error('Preview commands cannot create operation records.');
  }
  return {
    schemaVersion: 2,
    id,
    recordType: 'operation',
    sequence,
    startedAt: new Date().toISOString(),
    kind: plan.kind,
    status: 'running',
    command: plan.displayCommand,
    cwd: plan.cwd,
    skillNames: [...plan.skillNames],
    agentIds: [...plan.agentIds],
    ...(plan.scope ? {scope: plan.scope} : {}),
    snapshotId,
    snapshotPhase: 'prepared',
    affectedPaths: [...affectedPaths],
    mutationObserved: false,
    verificationMessages: [],
    logs: [],
  };
}
