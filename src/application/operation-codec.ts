import type {
  AtomicOperationRecordV2,
  FilesystemFingerprint,
  HistoryReadResult,
  OperationRecordV1,
  OperationSnapshotV1,
  OperationSnapshotV2,
  ProfileApplyRecordV2,
  ProfileApplyStepV2,
  RestoreRecordV2,
  SnapshotReadResult,
  SnapshotTargetV2,
  SupportedHistoryRecord,
  SupportedOperationSnapshot,
} from '../domain/operations.js';
import type {LinkKind, Scope} from '../domain/types.js';

type UnknownRecord = Record<string, unknown>;

const operationKinds = new Set(['install', 'update', 'remove', 'repair']);
const scopes = new Set(['project', 'user']);
const verificationStatuses = new Set(['verified', 'failed', 'indeterminate']);
const sha256Pattern = /^[a-f0-9]{64}$/;

function objectValue(value: unknown): UnknownRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : undefined;
}

function stringValue(value: unknown): value is string {
  return typeof value === 'string';
}

function numberValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function integerValue(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function booleanValue(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(stringValue);
}

function optionalString(value: unknown): value is string | undefined {
  return value === undefined || stringValue(value);
}

function optionalNumber(value: unknown): value is number | undefined {
  return value === undefined || numberValue(value);
}

function optionalScope(value: unknown): value is Scope | undefined {
  return value === undefined || (stringValue(value) && scopes.has(value));
}

function optionalVerification(value: unknown): value is 'verified' | 'failed' | 'indeterminate' | undefined {
  return value === undefined || (stringValue(value) && verificationStatuses.has(value));
}

function operationKind(value: unknown): value is 'install' | 'update' | 'remove' | 'repair' {
  return stringValue(value) && operationKinds.has(value);
}

function filesystemFingerprint(value: unknown): value is FilesystemFingerprint {
  const record = objectValue(value);
  if (!record) {
    return false;
  }
  const kind = record.nodeKind;
  const entryCount = record.entryCount;
  const byteCount = record.byteCount;
  return (
    record.algorithm === 'sha256-tree-v1' &&
    stringValue(kind) &&
    new Set(['missing', 'file', 'directory', 'symlink', 'special']).has(kind) &&
    stringValue(record.digest) &&
    sha256Pattern.test(record.digest) &&
    integerValue(entryCount) &&
    integerValue(byteCount) &&
    (kind === 'missing'
      ? entryCount === 0 && byteCount === 0 && record.linkTarget === undefined
      : entryCount >= 1 &&
        (kind === 'symlink'
          ? stringValue(record.linkTarget)
          : record.linkTarget === undefined))
  );
}

function snapshotTargetV2(value: unknown): value is SnapshotTargetV2 {
  const record = objectValue(value);
  const restore = objectValue(record?.restore);
  if (!record || !restore || !stringValue(restore.kind)) {
    return false;
  }
  const validRestore =
    restore.kind === 'absent' ||
    ((restore.kind === 'directory' || restore.kind === 'file') &&
      stringValue(restore.backupRelativePath)) ||
    (restore.kind === 'symlink' && stringValue(restore.linkTarget));
  return (
    stringValue(record.id) &&
    optionalString(record.skillName) &&
    optionalScope(record.scope) &&
    stringValue(record.logicalPath) &&
    stringArray(record.logicalPaths) &&
    record.logicalPaths.length > 0 &&
    stringValue(record.mutationPath) &&
    stringValue(record.allowedRoot) &&
    filesystemFingerprint(record.before) &&
    (record.after === undefined || filesystemFingerprint(record.after)) &&
    validRestore &&
    (record.backupFingerprint === undefined || filesystemFingerprint(record.backupFingerprint)) &&
    stringValue(record.restoreCapability) &&
    new Set([
      'safe',
      'unsupported-special-node',
      'unsupported-external-symlink-target',
      'unverifiable',
    ]).has(record.restoreCapability) &&
    optionalString(record.capabilityMessage)
  );
}

function snapshotV1(value: UnknownRecord, directory: string): OperationSnapshotV1 | undefined {
  if (
    value.schemaVersion !== 1 ||
    !stringValue(value.id) ||
    !operationKind(value.operationKind) ||
    !stringValue(value.createdAt) ||
    !optionalString(value.restoredAt) ||
    !stringArray(value.allowedRoots) ||
    !Array.isArray(value.entries) ||
    !stringArray(value.createdPaths)
  ) {
    return undefined;
  }
  const entries = value.entries.flatMap((item) => {
    const entry = objectValue(item);
    if (
      !entry ||
      !stringValue(entry.id) ||
      !stringValue(entry.skillName) ||
      !stringValue(entry.originalPath) ||
      !stringValue(entry.realPath) ||
      !stringValue(entry.backupRelativePath) ||
      (entry.linkKind !== 'directory' && entry.linkKind !== 'symlink') ||
      !optionalString(entry.linkTarget) ||
      !stringValue(entry.scope) ||
      !scopes.has(entry.scope)
    ) {
      return [];
    }
    return [{
      id: entry.id,
      skillName: entry.skillName,
      originalPath: entry.originalPath,
      realPath: entry.realPath,
      backupRelativePath: entry.backupRelativePath,
      linkKind: entry.linkKind as LinkKind,
      linkTarget: entry.linkTarget,
      scope: entry.scope as Scope,
    }];
  });
  if (entries.length !== value.entries.length) {
    return undefined;
  }
  return {
    schemaVersion: 1,
    id: value.id,
    operationKind: value.operationKind,
    createdAt: value.createdAt,
    restoredAt: value.restoredAt,
    directory,
    allowedRoots: value.allowedRoots,
    entries,
    createdPaths: value.createdPaths,
  };
}

function snapshotV2(value: UnknownRecord): OperationSnapshotV2 | undefined {
  if (
    value.schemaVersion !== 2 ||
    !stringValue(value.id) ||
    !stringValue(value.operationId) ||
    !operationKind(value.operationKind) ||
    !integerValue(value.sequence) ||
    !stringValue(value.createdAt) ||
    !optionalString(value.postStateCapturedAt) ||
    !optionalString(value.restoredAt) ||
    !stringValue(value.phase) ||
    !new Set(['prepared', 'finalized', 'incomplete', 'restored']).has(value.phase) ||
    !optionalString(value.incompleteReason) ||
    !stringArray(value.allowedRoots) ||
    !Array.isArray(value.targets) ||
    !value.targets.every(snapshotTargetV2) ||
    !stringValue(value.restoreCapability) ||
    !new Set(['safe', 'unverifiable', 'unsupported']).has(value.restoreCapability) ||
    !stringArray(value.restoreCapabilityMessages)
  ) {
    return undefined;
  }
  return value as unknown as OperationSnapshotV2;
}

function operationRecordV1(value: UnknownRecord): OperationRecordV1 | undefined {
  if (
    value.schemaVersion !== 1 ||
    !stringValue(value.id) ||
    !operationKind(value.kind) ||
    !stringValue(value.status) ||
    !new Set(['running', 'succeeded', 'failed', 'restored']).has(value.status) ||
    !stringValue(value.startedAt) ||
    !optionalString(value.finishedAt) ||
    !stringValue(value.command) ||
    !stringValue(value.cwd) ||
    !stringArray(value.skillNames) ||
    !stringArray(value.agentIds) ||
    !optionalScope(value.scope) ||
    !stringValue(value.snapshotId) ||
    !optionalNumber(value.exitCode) ||
    !optionalVerification(value.verificationStatus) ||
    !stringArray(value.verificationMessages) ||
    !stringArray(value.logs) ||
    !optionalString(value.error)
  ) {
    return undefined;
  }
  return value as unknown as OperationRecordV1;
}

function historyBaseV2(value: UnknownRecord): boolean {
  return (
    value.schemaVersion === 2 &&
    stringValue(value.id) &&
    stringValue(value.recordType) &&
    integerValue(value.sequence) &&
    stringValue(value.startedAt) &&
    optionalString(value.finishedAt)
  );
}

function atomicOperationRecordV2(value: UnknownRecord): AtomicOperationRecordV2 | undefined {
  if (
    !historyBaseV2(value) ||
    value.recordType !== 'operation' ||
    !operationKind(value.kind) ||
    !stringValue(value.status) ||
    !new Set(['running', 'succeeded', 'failed', 'interrupted']).has(value.status) ||
    !stringValue(value.command) ||
    !stringValue(value.cwd) ||
    !stringArray(value.skillNames) ||
    !stringArray(value.agentIds) ||
    !optionalScope(value.scope) ||
    !stringValue(value.snapshotId) ||
    !optionalString(value.parentBatchId) ||
    !optionalString(value.stepId) ||
    !(value.stepIndex === undefined || integerValue(value.stepIndex)) ||
    !stringArray(value.affectedPaths) ||
    !booleanValue(value.mutationObserved) ||
    !optionalNumber(value.exitCode) ||
    !optionalVerification(value.verificationStatus) ||
    !stringArray(value.verificationMessages) ||
    !stringArray(value.logs) ||
    !optionalString(value.errorCode) ||
    !optionalString(value.error)
  ) {
    return undefined;
  }
  return value as unknown as AtomicOperationRecordV2;
}

function profileStepV2(value: unknown): value is ProfileApplyStepV2 {
  const step = objectValue(value);
  return Boolean(
    step &&
    stringValue(step.id) &&
    integerValue(step.index) &&
    stringValue(step.action) &&
    new Set(['install', 'remove', 'skip']).has(step.action) &&
    stringValue(step.skillName) &&
    stringValue(step.scope) &&
    scopes.has(step.scope) &&
    stringArray(step.agentIds) &&
    stringValue(step.status) &&
    new Set(['planned', 'running', 'succeeded', 'failed', 'skipped', 'not-run']).has(step.status) &&
    optionalString(step.reason) &&
    optionalString(step.operationRecordId) &&
    optionalString(step.snapshotId) &&
    optionalVerification(step.verificationStatus) &&
    (step.mutationObserved === undefined || booleanValue(step.mutationObserved)) &&
    optionalString(step.errorCode) &&
    optionalString(step.errorMessage),
  );
}

function profileApplyRecordV2(value: UnknownRecord): ProfileApplyRecordV2 | undefined {
  const profile = objectValue(value.profile);
  const finalDiffSummary = objectValue(value.finalDiffSummary);
  if (
    !historyBaseV2(value) ||
    value.recordType !== 'profile-apply' ||
    !stringValue(value.status) ||
    !new Set([
      'running',
      'succeeded',
      'completed-with-drift',
      'partially-succeeded',
      'failed',
      'interrupted',
    ]).has(value.status) ||
    !profile ||
    !stringValue(profile.name) ||
    !stringValue(profile.path) ||
    !stringValue(profile.digest) ||
    !stringValue(value.initialDiffDigest) ||
    !Array.isArray(value.steps) ||
    !value.steps.every(profileStepV2) ||
    !(
      value.finalDiffSummary === undefined ||
      (finalDiffSummary && Object.values(finalDiffSummary).every(numberValue))
    )
  ) {
    return undefined;
  }
  return value as unknown as ProfileApplyRecordV2;
}

function restoreRecordV2(value: UnknownRecord): RestoreRecordV2 | undefined {
  if (
    !historyBaseV2(value) ||
    value.recordType !== 'restore' ||
    !stringValue(value.status) ||
    !new Set(['running', 'succeeded', 'failed', 'partially-restored']).has(value.status) ||
    !stringArray(value.restoresRecordIds) ||
    !stringArray(value.snapshotIds) ||
    !optionalString(value.rescueSnapshotId) ||
    value.safety !== 'verified-v2' ||
    !stringArray(value.restoredPaths) ||
    !stringArray(value.conflictPaths) ||
    !optionalString(value.errorCode) ||
    !optionalString(value.error)
  ) {
    return undefined;
  }
  return value as unknown as RestoreRecordV2;
}

function historyV2(value: UnknownRecord): SupportedHistoryRecord | undefined {
  if (value.recordType === 'operation') {
    return atomicOperationRecordV2(value);
  }
  if (value.recordType === 'profile-apply') {
    return profileApplyRecordV2(value);
  }
  if (value.recordType === 'restore') {
    return restoreRecordV2(value);
  }
  return undefined;
}

function parseJson(text: string): {value?: unknown; error?: string} {
  try {
    return {value: JSON.parse(text) as unknown};
  } catch (caught) {
    return {error: caught instanceof Error ? caught.message : 'Invalid JSON.'};
  }
}

function schemaVersion(value: unknown): number | undefined {
  const record = objectValue(value);
  return record && numberValue(record.schemaVersion) ? record.schemaVersion : undefined;
}

export function parseSnapshotManifest(
  text: string,
  path: string,
  expectedId: string,
  directory: string,
): SnapshotReadResult {
  const parsed = parseJson(text);
  if (parsed.error) {
    return {kind: 'malformed', path, expectedId, message: `Invalid snapshot JSON: ${parsed.error}`};
  }
  const version = schemaVersion(parsed.value);
  if (version === undefined) {
    return {kind: 'malformed', path, expectedId, message: 'Snapshot schemaVersion is missing or invalid.'};
  }
  if (version !== 1 && version !== 2) {
    return {
      kind: 'unsupported',
      path,
      expectedId,
      schemaVersion: version,
      message: `Unsupported snapshot schemaVersion ${version}.`,
    };
  }
  const value = objectValue(parsed.value)!;
  const snapshot: SupportedOperationSnapshot | undefined =
    version === 1 ? snapshotV1(value, directory) : snapshotV2(value);
  if (!snapshot) {
    return {kind: 'malformed', path, expectedId, message: `Invalid snapshot schema v${version} document.`};
  }
  if (snapshot.id !== expectedId) {
    return {kind: 'malformed', path, expectedId, message: 'Snapshot ID does not match its directory.'};
  }
  return {kind: 'supported', path, directory, snapshot};
}

export function parseHistoryDocument(
  text: string,
  path: string,
  expectedId: string,
): HistoryReadResult {
  const parsed = parseJson(text);
  if (parsed.error) {
    return {kind: 'malformed', path, expectedId, message: `Invalid History JSON: ${parsed.error}`};
  }
  const version = schemaVersion(parsed.value);
  if (version === undefined) {
    return {kind: 'malformed', path, expectedId, message: 'History schemaVersion is missing or invalid.'};
  }
  if (version !== 1 && version !== 2) {
    return {
      kind: 'unsupported',
      path,
      expectedId,
      schemaVersion: version,
      message: `Unsupported History schemaVersion ${version}.`,
    };
  }
  const value = objectValue(parsed.value)!;
  const record = version === 1 ? operationRecordV1(value) : historyV2(value);
  if (!record) {
    return {kind: 'malformed', path, expectedId, message: `Invalid History schema v${version} document.`};
  }
  if (record.id !== expectedId) {
    return {kind: 'malformed', path, expectedId, message: 'History ID does not match its filename.'};
  }
  return {kind: 'supported', path, record};
}
