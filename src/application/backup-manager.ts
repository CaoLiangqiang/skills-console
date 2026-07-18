import {randomUUID} from 'node:crypto';
import {
  cp,
  lstat,
  mkdir,
  realpath,
  rename,
  rm,
  symlink,
} from 'node:fs/promises';
import {dirname, isAbsolute, join, relative, resolve} from 'node:path';

import type {SkillsCommandPlan} from '../adapters/skills-cli/types.js';
import {skillsLockPath} from '../adapters/filesystem/skills-lock.js';
import type {
  OperationSnapshot,
  OperationSnapshotV1,
  OperationSnapshotV2,
  SnapshotTargetV2,
  SupportedOperationSnapshot,
  RestoreResult,
} from '../domain/operations.js';
import {OperationError} from '../domain/operation-errors.js';
import type {Inventory, Scope} from '../domain/types.js';
import {
  FilesystemFingerprintError,
  fingerprintFilesystemPath,
  type FilesystemFingerprintOptions,
} from '../platform/filesystem-fingerprint.js';
import {ensurePrivateDataDirectory} from '../platform/private-store.js';
import type {DataRootWriteLease} from '../platform/write-lock.js';
import {assertDataRootWriteLease} from '../platform/write-lock.js';
import {
  assertSnapshotOwnsCurrentRevisions,
  recordFinalizedSnapshotState,
  recordRestoredSnapshotState,
} from './control-state.js';
import {
  normalizeSnapshotTargetPlans,
  resolveSnapshotTargetPlans,
  type SnapshotTargetPlan,
} from './snapshot-target-resolver.js';
import {
  readOperationSnapshotManifest,
  snapshotDirectory,
  writeOperationSnapshotV2,
} from './snapshot-store.js';

function isContained(root: string, target: string, allowRoot = false): boolean {
  const relativePath = relative(resolve(root), resolve(target));
  if (!relativePath) {
    return allowRoot;
  }
  return !relativePath.startsWith('..') && !isAbsolute(relativePath);
}

export interface SnapshotMutationHint {
  path: string;
  allowedRoot: string;
  logicalPath?: string;
  skillName?: string;
  scope?: Scope;
}

export interface CreateOperationSnapshotOptions {
  operationId: string;
  sequence: number;
  lease: DataRootWriteLease;
  targets?: SnapshotMutationHint[];
  fingerprintOptions?: FilesystemFingerprintOptions;
}

export interface FinalizeOperationSnapshotOptions {
  dataRoot: string;
  lease: DataRootWriteLease;
  fingerprintOptions?: FilesystemFingerprintOptions;
}

function errno(caught: unknown, code: string): boolean {
  return caught instanceof Error && 'code' in caught && caught.code === code;
}

function plansForSnapshot(
  plan: SkillsCommandPlan,
  inventory: Inventory,
  runtimeEnvironment: NodeJS.ProcessEnv,
  explicitTargets?: SnapshotMutationHint[],
): SnapshotTargetPlan[] {
  const candidates: Parameters<typeof normalizeSnapshotTargetPlans>[0] = explicitTargets
    ? explicitTargets.map((hint) => ({
        ...(hint.skillName ? {skillName: hint.skillName} : {}),
        scope: hint.scope ?? plan.scope!,
        logicalPath: resolve(hint.logicalPath ?? hint.path),
        mutationPath: resolve(hint.path),
        allowedRoot: resolve(hint.allowedRoot),
        origin: 'inventory-installation' as const,
        restoreCapability: 'safe' as const,
      }))
    : resolveSnapshotTargetPlans(plan, inventory, runtimeEnvironment).flatMap((target) =>
        target.logicalPaths.map((logicalPath) => ({
          ...(target.skillName ? {skillName: target.skillName} : {}),
          scope: target.scope,
          logicalPath,
          mutationPath: target.mutationPath,
          allowedRoot: target.allowedRoot,
          origin: target.origin,
          restoreCapability: target.restoreCapability,
          ...(target.capabilityMessage
            ? {capabilityMessage: target.capabilityMessage}
            : {}),
        })),
      );
  if (!explicitTargets && plan.scope) {
    const lockPath = resolve(
      skillsLockPath(inventory.environment, plan.scope, runtimeEnvironment),
    );
    candidates.push({
      logicalPath: lockPath,
      mutationPath: lockPath,
      allowedRoot: dirname(lockPath),
      scope: plan.scope,
      origin: 'command-footprint',
      restoreCapability: 'safe',
    });
  }
  if (candidates.some((candidate) => !candidate.scope)) {
    throw new OperationError(
      'RESTORE_CAPABILITY_UNSUPPORTED',
      'Every Snapshot v2 target requires an explicit scope.',
    );
  }
  return normalizeSnapshotTargetPlans(candidates);
}

async function assertSafeTargetParent(target: SnapshotTargetPlan): Promise<void> {
  if (!isContained(target.allowedRoot, target.mutationPath)) {
    throw new OperationError(
      'RESTORE_PATH_UNSAFE',
      `Snapshot target is outside its approved root: ${target.mutationPath}`,
      {details: {path: target.mutationPath, allowedRoot: target.allowedRoot}},
    );
  }
  let current = dirname(target.mutationPath);
  while (isContained(target.allowedRoot, current, true)) {
    try {
      const stats = await lstat(current);
      if (stats.isSymbolicLink()) {
        throw new OperationError(
          'RESTORE_PATH_UNSAFE',
          `Snapshot target parent is a symlink: ${current}`,
          {details: {path: target.mutationPath, parent: current}},
        );
      }
      if (!stats.isDirectory()) {
        throw new OperationError(
          'RESTORE_PATH_UNSAFE',
          `Snapshot target parent is not a directory: ${current}`,
          {details: {path: target.mutationPath, parent: current}},
        );
      }
    } catch (caught) {
      if (caught instanceof OperationError) {
        throw caught;
      }
      if (!errno(caught, 'ENOENT')) {
        throw new OperationError(
          'RESTORE_PATH_UNSAFE',
          `Unable to inspect Snapshot target parent: ${current}`,
          {cause: caught, details: {path: target.mutationPath, parent: current}},
        );
      }
    }
    if (current === target.allowedRoot) {
      break;
    }
    current = dirname(current);
  }
  try {
    const rootStats = await lstat(target.allowedRoot);
    if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
      throw new OperationError(
        'RESTORE_PATH_UNSAFE',
        `Approved Snapshot root is not a real directory: ${target.allowedRoot}`,
      );
    }
    const physicalRoot = await realpath(target.allowedRoot);
    let ancestor = dirname(target.mutationPath);
    while (isContained(target.allowedRoot, ancestor, true)) {
      try {
        const physicalAncestor = await realpath(ancestor);
        if (!isContained(physicalRoot, physicalAncestor, true)) {
          throw new OperationError(
            'RESTORE_PATH_UNSAFE',
            `Snapshot target parent resolves outside its approved root: ${ancestor}`,
          );
        }
        break;
      } catch (caught) {
        if (caught instanceof OperationError) {
          throw caught;
        }
        if (!errno(caught, 'ENOENT')) {
          throw caught;
        }
      }
      if (ancestor === target.allowedRoot) {
        break;
      }
      ancestor = dirname(ancestor);
    }
  } catch (caught) {
    if (caught instanceof OperationError) {
      throw caught;
    }
    if (!errno(caught, 'ENOENT')) {
      throw new OperationError(
        'RESTORE_PATH_UNSAFE',
        `Unable to validate approved Snapshot root: ${target.allowedRoot}`,
        {cause: caught},
      );
    }
  }
}

function fingerprintsExactlyEqual(
  left: SnapshotTargetV2['before'],
  right: SnapshotTargetV2['before'],
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function fingerprintFailure(path: string, caught: unknown): OperationError {
  return new OperationError(
    'RESTORE_CAPABILITY_UNSUPPORTED',
    `Cannot safely fingerprint Snapshot target before mutation: ${path}`,
    {
      cause: caught,
      details: {
        path,
        ...(caught instanceof FilesystemFingerprintError ? {fingerprintCode: caught.code} : {}),
      },
    },
  );
}

async function captureTargetBefore(
  dataRoot: string,
  snapshotId: string,
  target: SnapshotTargetPlan,
  fingerprintOptions: FilesystemFingerprintOptions,
): Promise<SnapshotTargetV2> {
  let before: SnapshotTargetV2['before'];
  try {
    before = await fingerprintFilesystemPath(target.mutationPath, {
      ...fingerprintOptions,
      rejectSpecialNodes: true,
    });
  } catch (caught) {
    throw fingerprintFailure(target.mutationPath, caught);
  }
  if (before.nodeKind === 'special') {
    throw new OperationError(
      'RESTORE_CAPABILITY_UNSUPPORTED',
      `Cannot safely snapshot special filesystem node: ${target.mutationPath}`,
    );
  }
  const id = target.id;
  let restore: SnapshotTargetV2['restore'];
  let backupFingerprint: SnapshotTargetV2['backupFingerprint'];
  if (before.nodeKind === 'missing') {
    restore = {kind: 'absent'};
  } else if (before.nodeKind === 'symlink') {
    restore = {kind: 'symlink', linkTarget: before.linkTarget!};
  } else {
    const backupRelativePath = join('content', id);
    const backupPath = join(snapshotDirectory(dataRoot, snapshotId), backupRelativePath);
    const contentDirectory = await ensurePrivateDataDirectory(
      dataRoot,
      ['backups', snapshotId, 'content'],
    );
    const temporaryPath = join(contentDirectory, `.${id}.${randomUUID()}.tmp`);
    try {
      await cp(target.mutationPath, temporaryPath, {
        recursive: true,
        dereference: false,
        verbatimSymlinks: true,
        force: false,
        errorOnExist: true,
        preserveTimestamps: true,
      });
      backupFingerprint = await fingerprintFilesystemPath(temporaryPath, {
        ...fingerprintOptions,
        rejectSpecialNodes: true,
      });
      if (!fingerprintsExactlyEqual(backupFingerprint, before)) {
        throw new OperationError(
          'SNAPSHOT_CORRUPT',
          `Backup fingerprint does not match its source: ${target.mutationPath}`,
        );
      }
      await rename(temporaryPath, backupPath);
    } catch (caught) {
      await rm(temporaryPath, {recursive: true, force: true});
      throw caught;
    }
    restore = {
      kind: before.nodeKind,
      backupRelativePath,
    };
  }
  return {
    id,
    ...(target.skillName ? {skillName: target.skillName} : {}),
    ...(target.scope ? {scope: target.scope} : {}),
    logicalPath: target.logicalPath,
    logicalPaths: [...target.logicalPaths],
    mutationPath: target.mutationPath,
    allowedRoot: target.allowedRoot,
    before,
    restore,
    ...(backupFingerprint ? {backupFingerprint} : {}),
    restoreCapability: 'safe',
  };
}

export async function createOperationSnapshot(
  plan: SkillsCommandPlan,
  inventory: Inventory,
  dataRoot: string,
  runtimeEnvironment: NodeJS.ProcessEnv,
  options: CreateOperationSnapshotOptions,
): Promise<OperationSnapshot> {
  if (plan.kind === 'preview') {
    throw new Error('Cannot snapshot a preview command.');
  }
  assertDataRootWriteLease(options.lease, dataRoot);
  options.lease.assertHealthy();
  const planned = plansForSnapshot(
    plan,
    inventory,
    runtimeEnvironment,
    options.targets,
  );
  for (const target of planned) {
    if (target.restoreCapability !== 'safe') {
      throw new OperationError(
        'RESTORE_CAPABILITY_UNSUPPORTED',
        target.capabilityMessage ?? `Snapshot target is not safely recoverable: ${target.mutationPath}`,
        {details: {path: target.mutationPath, capability: target.restoreCapability}},
      );
    }
    await assertSafeTargetParent(target);
  }
  const id = randomUUID();
  await ensurePrivateDataDirectory(dataRoot, ['backups', id]);
  const targets: SnapshotTargetV2[] = [];
  try {
    for (const target of planned) {
      targets.push(
        await captureTargetBefore(
          dataRoot,
          id,
          target,
          options.fingerprintOptions ?? {},
        ),
      );
    }
  } catch (caught) {
    await rm(snapshotDirectory(dataRoot, id), {recursive: true, force: true});
    throw caught;
  }
  const snapshot: OperationSnapshotV2 = {
    schemaVersion: 2,
    id,
    operationId: options.operationId,
    operationKind: plan.kind,
    sequence: options.sequence,
    createdAt: new Date().toISOString(),
    phase: 'prepared',
    allowedRoots: [...new Set(planned.map((target) => target.allowedRoot))].sort(),
    targets,
    restoreCapability: 'safe',
    restoreCapabilityMessages: [],
  };
  await writeOperationSnapshotV2(snapshot, dataRoot);
  return snapshot;
}

export async function finalizeOperationSnapshot(
  snapshot: OperationSnapshot,
  options: FinalizeOperationSnapshotOptions,
): Promise<OperationSnapshot> {
  assertDataRootWriteLease(options.lease, options.dataRoot);
  options.lease.assertHealthy();
  const messages: string[] = [];
  for (const target of snapshot.targets) {
    try {
      target.after = await fingerprintFilesystemPath(target.mutationPath, {
        ...(options.fingerprintOptions ?? {}),
        rejectSpecialNodes: true,
      });
    } catch (caught) {
      target.restoreCapability = 'unverifiable';
      target.capabilityMessage =
        caught instanceof Error ? caught.message : 'Unable to capture post-state.';
      messages.push(`${target.mutationPath}: ${target.capabilityMessage}`);
    }
  }
  snapshot.postStateCapturedAt = new Date().toISOString();
  snapshot.restoreCapability = messages.length === 0 ? 'safe' : 'unverifiable';
  snapshot.restoreCapabilityMessages = messages;
  snapshot.phase = messages.length === 0 ? 'finalized' : 'incomplete';
  if (messages.length > 0) {
    snapshot.incompleteReason = messages.join(' ');
  } else {
    delete snapshot.incompleteReason;
  }
  await writeOperationSnapshotV2(snapshot, options.dataRoot);
  try {
    await recordFinalizedSnapshotState(options.dataRoot, options.lease, snapshot);
  } catch (caught) {
    snapshot.phase = 'incomplete';
    snapshot.restoreCapability = 'unverifiable';
    snapshot.incompleteReason =
      caught instanceof Error ? caught.message : 'Unable to persist Snapshot control state.';
    snapshot.restoreCapabilityMessages = [snapshot.incompleteReason];
    await writeOperationSnapshotV2(snapshot, options.dataRoot);
  }
  return snapshot;
}

export function snapshotMutationObserved(snapshot: OperationSnapshotV2): boolean {
  return snapshot.targets.some(
    (target) => target.after && !fingerprintsExactlyEqual(target.before, target.after),
  );
}

export async function markOperationSnapshotIncomplete(
  snapshot: OperationSnapshotV2,
  options: FinalizeOperationSnapshotOptions,
  reason: string,
): Promise<void> {
  assertDataRootWriteLease(options.lease, options.dataRoot);
  snapshot.phase = 'incomplete';
  snapshot.postStateCapturedAt = new Date().toISOString();
  snapshot.incompleteReason = reason;
  snapshot.restoreCapability = 'unverifiable';
  snapshot.restoreCapabilityMessages = [reason];
  await writeOperationSnapshotV2(snapshot, options.dataRoot);
}

export async function loadOperationSnapshot(
  snapshotId: string,
  dataRoot: string,
): Promise<SupportedOperationSnapshot> {
  const result = await readOperationSnapshotManifest(snapshotId, dataRoot);
  if (result.kind === 'malformed') {
    throw new OperationError('SNAPSHOT_MALFORMED', result.message, {
      details: {snapshotId, path: result.path},
    });
  }
  if (result.kind === 'unsupported') {
    throw new OperationError('SNAPSHOT_UNSUPPORTED_SCHEMA', result.message, {
      details: {
        snapshotId,
        path: result.path,
        schemaVersion: result.schemaVersion,
      },
    });
  }
  return result.snapshot;
}

interface LegacySnapshotPreflight {
  targetCount: number;
  backupCount: number;
}

interface AllowedRoot {
  lexicalPath: string;
}

function operationError(
  code: 'RESTORE_PATH_UNSAFE' | 'SNAPSHOT_CORRUPT',
  message: string,
  snapshot: OperationSnapshotV1,
  details: Record<string, unknown> = {},
): OperationError {
  return new OperationError(code, message, {
    details: {snapshotId: snapshot.id, ...details},
  });
}

function assertAbsolutePath(
  snapshot: OperationSnapshotV1,
  path: string,
  label: string,
): string {
  if (!isAbsolute(path) || path.includes('\0')) {
    throw operationError(
      'RESTORE_PATH_UNSAFE',
      `${label} is not a safe absolute path.`,
      snapshot,
      {path},
    );
  }
  return resolve(path);
}

function readAllowedRoots(snapshot: OperationSnapshotV1): AllowedRoot[] {
  if (snapshot.allowedRoots.length === 0) {
    throw operationError(
      'SNAPSHOT_CORRUPT',
      'Legacy snapshot does not record any allowed Skill roots.',
      snapshot,
    );
  }
  const roots: AllowedRoot[] = [];
  for (const value of snapshot.allowedRoots) {
    const lexicalPath = assertAbsolutePath(snapshot, value, 'Allowed root');
    if (!roots.some((root) => root.lexicalPath === lexicalPath)) {
      roots.push({lexicalPath});
    }
  }
  return roots.sort((left, right) => right.lexicalPath.length - left.lexicalPath.length);
}

function assertTargetPath(
  snapshot: OperationSnapshotV1,
  roots: AllowedRoot[],
  value: string,
  label: string,
): string {
  const path = assertAbsolutePath(snapshot, value, label);
  const root = roots.find((candidate) => isContained(candidate.lexicalPath, path));
  if (!root) {
    throw operationError(
      'RESTORE_PATH_UNSAFE',
      `Refusing to restore a path outside recorded Skill roots: ${path}`,
      snapshot,
      {path},
    );
  }

  return path;
}

function assertNoTargetOverlap(snapshot: OperationSnapshotV1, paths: string[]): void {
  const sorted = [...paths].sort(
    (left, right) => left.length - right.length || left.localeCompare(right),
  );
  for (let index = 0; index < sorted.length; index += 1) {
    for (let next = index + 1; next < sorted.length; next += 1) {
      if (sorted[index] === sorted[next] || isContained(sorted[index]!, sorted[next]!)) {
        throw operationError(
          'RESTORE_PATH_UNSAFE',
          'Legacy snapshot contains duplicate or overlapping restore targets.',
          snapshot,
          {ancestor: sorted[index], descendant: sorted[next]},
        );
      }
    }
  }
}

async function preflightLegacyOperationSnapshot(
  snapshot: OperationSnapshotV1,
): Promise<LegacySnapshotPreflight> {
  const snapshotDirectory = assertAbsolutePath(snapshot, snapshot.directory, 'Snapshot directory');
  let snapshotPhysicalPath: string;
  try {
    const snapshotStats = await lstat(snapshotDirectory);
    if (!snapshotStats.isDirectory()) {
      throw new Error('Snapshot path is not a directory.');
    }
    snapshotPhysicalPath = await realpath(snapshotDirectory);
  } catch (caught) {
    throw operationError(
      'SNAPSHOT_CORRUPT',
      `Legacy snapshot directory is unavailable: ${snapshotDirectory}`,
      snapshot,
      {path: snapshotDirectory, cause: caught instanceof Error ? caught.message : String(caught)},
    );
  }

  const roots = readAllowedRoots(snapshot);
  const targetPaths: string[] = [];
  for (const createdPath of snapshot.createdPaths) {
    targetPaths.push(assertTargetPath(snapshot, roots, createdPath, 'Created path'));
  }

  const backupPaths = new Set<string>();
  for (const entry of snapshot.entries) {
    targetPaths.push(assertTargetPath(snapshot, roots, entry.originalPath, 'Original path'));
    assertAbsolutePath(snapshot, entry.realPath, 'Recorded real path');
    if (!entry.backupRelativePath || isAbsolute(entry.backupRelativePath)) {
      throw operationError(
        'RESTORE_PATH_UNSAFE',
        'Snapshot content path must be a non-empty relative path.',
        snapshot,
        {backupRelativePath: entry.backupRelativePath},
      );
    }
    const backupPath = resolve(snapshotDirectory, entry.backupRelativePath);
    if (!isContained(snapshotDirectory, backupPath) || backupPaths.has(backupPath)) {
      throw operationError(
        'RESTORE_PATH_UNSAFE',
        'Snapshot content path escapes its backup directory or is duplicated.',
        snapshot,
        {backupPath},
      );
    }
    backupPaths.add(backupPath);
    try {
      const backupStats = await lstat(backupPath);
      if (!backupStats.isDirectory()) {
        throw new Error('Legacy backup entry is not a directory.');
      }
      const physicalBackupPath = await realpath(backupPath);
      if (!isContained(snapshotPhysicalPath, physicalBackupPath)) {
        throw new Error('Legacy backup entry resolves outside the snapshot directory.');
      }
    } catch (caught) {
      throw operationError(
        'SNAPSHOT_CORRUPT',
        `Legacy backup content is missing or invalid: ${backupPath}`,
        snapshot,
        {path: backupPath, cause: caught instanceof Error ? caught.message : String(caught)},
      );
    }
  }
  assertNoTargetOverlap(snapshot, targetPaths);
  return {targetCount: targetPaths.length, backupCount: backupPaths.size};
}

export async function restoreOperationSnapshot(
  snapshot: OperationSnapshotV1,
): Promise<RestoreResult> {
  const preflight = await preflightLegacyOperationSnapshot(snapshot);
  throw new OperationError(
    'SNAPSHOT_LEGACY_UNVERIFIED',
    'Legacy v1 snapshots are read-only because they do not contain verified before/after fingerprints.',
    {
      details: {
        snapshotId: snapshot.id,
        schemaVersion: snapshot.schemaVersion,
        targetCount: preflight.targetCount,
        backupCount: preflight.backupCount,
      },
    },
  );
}

export interface VerifiedRestoreAuthorization {
  roots: string[];
  exactPaths: string[];
}

export interface PreparedOperationRestore {
  snapshotId: string;
  rescueSnapshotId: string;
  targetPaths: string[];
  execute: () => Promise<RestoreResult>;
}

export interface PrepareOperationRestoreOptions {
  lease: DataRootWriteLease;
  restoreOperationId: string;
  sequence: number;
  /** Injectable filesystem boundary used by restore fault tests. */
  renamePath?: typeof rename;
}

function fingerprintsEqual(
  left: SnapshotTargetV2['before'],
  right: SnapshotTargetV2['before'],
): boolean {
  return (
    left.algorithm === right.algorithm &&
    left.nodeKind === right.nodeKind &&
    left.digest === right.digest &&
    left.entryCount === right.entryCount &&
    left.byteCount === right.byteCount &&
    left.linkTarget === right.linkTarget
  );
}

function v2Error(
  code:
    | 'RESTORE_PATH_UNSAFE'
    | 'SNAPSHOT_CORRUPT'
    | 'RESTORE_CONFLICT'
    | 'RESTORE_BACKUP_TAMPERED'
    | 'RESTORE_COMMIT_FAILED',
  message: string,
  snapshot: OperationSnapshotV2,
  details: Record<string, unknown> = {},
): OperationError {
  return new OperationError(code, message, {
    details: {snapshotId: snapshot.id, ...details},
  });
}

function assertAuthorizedV2Target(
  snapshot: OperationSnapshotV2,
  target: SnapshotTargetV2,
  authorization: VerifiedRestoreAuthorization,
): void {
  const path = resolve(target.mutationPath);
  const allowedRoot = resolve(target.allowedRoot);
  if (
    !isAbsolute(target.mutationPath) ||
    !isAbsolute(target.allowedRoot) ||
    target.mutationPath.includes('\0') ||
    target.allowedRoot.includes('\0') ||
    !isContained(allowedRoot, path)
  ) {
    throw v2Error(
      'RESTORE_PATH_UNSAFE',
      `Snapshot target is outside its recorded root: ${target.mutationPath}`,
      snapshot,
      {path: target.mutationPath, allowedRoot: target.allowedRoot},
    );
  }
  const exact = authorization.exactPaths.some((candidate) => resolve(candidate) === path);
  const rooted = authorization.roots.some(
    (candidate) =>
      resolve(candidate) === allowedRoot && isContained(resolve(candidate), path),
  );
  if (!exact && !rooted) {
    throw v2Error(
      'RESTORE_PATH_UNSAFE',
      `Snapshot target is not an authorized Skill or lockfile path: ${path}`,
      snapshot,
      {path, allowedRoot},
    );
  }
}

function withControlStateAuthorization(
  snapshot: OperationSnapshotV2,
  authorization: VerifiedRestoreAuthorization,
): VerifiedRestoreAuthorization {
  return {
    roots: [...authorization.roots],
    exactPaths: [
      ...new Set([
        ...authorization.exactPaths.map((path) => resolve(path)),
        ...snapshot.targets.map((target) => resolve(target.mutationPath)),
      ]),
    ],
  };
}

async function assertSafeV2Parent(
  snapshot: OperationSnapshotV2,
  target: SnapshotTargetV2,
): Promise<void> {
  const path = resolve(target.mutationPath);
  const root = resolve(target.allowedRoot);
  let physicalRoot: string;
  try {
    const stats = await lstat(root);
    if (!stats.isDirectory()) {
      throw new Error('Authorized root is not a directory.');
    }
    physicalRoot = await realpath(root);
  } catch (caught) {
    throw v2Error(
      'RESTORE_PATH_UNSAFE',
      `Authorized restore root is unavailable: ${root}`,
      snapshot,
      {path, root, cause: caught instanceof Error ? caught.message : String(caught)},
    );
  }
  let ancestor = dirname(path);
  while (isContained(root, ancestor, true)) {
    try {
      const stats = await lstat(ancestor);
      if (!stats.isDirectory()) {
        throw new Error('Restore parent is not a directory.');
      }
      const physical = await realpath(ancestor);
      if (!isContained(physicalRoot, physical, true)) {
        throw new Error('Restore parent resolves outside its authorized root.');
      }
      return;
    } catch (caught) {
      if (!(caught instanceof Error && 'code' in caught && caught.code === 'ENOENT')) {
        throw v2Error(
          'RESTORE_PATH_UNSAFE',
          `Unable to verify restore parent: ${ancestor}`,
          snapshot,
          {path, ancestor, cause: caught instanceof Error ? caught.message : String(caught)},
        );
      }
    }
    if (ancestor === root) {
      break;
    }
    ancestor = dirname(ancestor);
  }
  throw v2Error(
    'RESTORE_PATH_UNSAFE',
    `No safe existing parent is available for restore target: ${path}`,
    snapshot,
    {path, root},
  );
}

function backupPathForTarget(
  snapshot: OperationSnapshotV2,
  target: SnapshotTargetV2,
  dataRoot: string,
): string | undefined {
  if (target.restore.kind !== 'file' && target.restore.kind !== 'directory') {
    return undefined;
  }
  const directory = snapshotDirectory(dataRoot, snapshot.id);
  const path = resolve(directory, target.restore.backupRelativePath);
  if (!target.restore.backupRelativePath || !isContained(directory, path)) {
    throw v2Error(
      'RESTORE_PATH_UNSAFE',
      'Snapshot backup path escapes its snapshot directory.',
      snapshot,
      {path},
    );
  }
  return path;
}

async function preflightV2Snapshot(
  snapshot: OperationSnapshotV2,
  dataRoot: string,
  authorization: VerifiedRestoreAuthorization,
): Promise<void> {
  if (snapshot.phase !== 'finalized' || snapshot.restoreCapability !== 'safe') {
    throw new OperationError(
      'SNAPSHOT_NOT_FINALIZED',
      `Snapshot ${snapshot.id} is ${snapshot.phase} and is not restore-eligible.`,
      {details: {snapshotId: snapshot.id, phase: snapshot.phase}},
    );
  }
  const paths = snapshot.targets.map((target) => resolve(target.mutationPath));
  const sorted = [...paths].sort(
    (left, right) => left.length - right.length || left.localeCompare(right),
  );
  for (let index = 0; index < sorted.length; index += 1) {
    for (let next = index + 1; next < sorted.length; next += 1) {
      if (sorted[index] === sorted[next] || isContained(sorted[index]!, sorted[next]!)) {
        throw v2Error(
          'RESTORE_PATH_UNSAFE',
          'Snapshot contains duplicate or overlapping mutation paths.',
          snapshot,
          {ancestor: sorted[index], descendant: sorted[next]},
        );
      }
    }
  }

  for (const target of snapshot.targets) {
    assertAuthorizedV2Target(snapshot, target, authorization);
    await assertSafeV2Parent(snapshot, target);
    if (!target.after || target.restoreCapability !== 'safe') {
      throw new OperationError(
        'RESTORE_CAPABILITY_UNSUPPORTED',
        `Snapshot target has no verified post-state: ${target.mutationPath}`,
        {details: {snapshotId: snapshot.id, path: target.mutationPath}},
      );
    }
    const current = await fingerprintFilesystemPath(target.mutationPath);
    if (!fingerprintsEqual(current, target.after)) {
      throw v2Error(
        'RESTORE_CONFLICT',
        `Restore conflict: ${target.mutationPath} changed after the operation.`,
        snapshot,
        {path: target.mutationPath, expected: target.after.digest, actual: current.digest},
      );
    }
    const backupPath = backupPathForTarget(snapshot, target, dataRoot);
    if (backupPath) {
      if (!target.backupFingerprint) {
        throw v2Error(
          'SNAPSHOT_CORRUPT',
          `Snapshot backup has no recorded fingerprint: ${backupPath}`,
          snapshot,
          {path: backupPath},
        );
      }
      const actualBackup = await fingerprintFilesystemPath(backupPath);
      if (
        !fingerprintsEqual(actualBackup, target.backupFingerprint) ||
        !fingerprintsEqual(actualBackup, target.before)
      ) {
        throw v2Error(
          'RESTORE_BACKUP_TAMPERED',
          `Snapshot backup fingerprint mismatch: ${backupPath}`,
          snapshot,
          {path: backupPath},
        );
      }
    } else if (
      (target.restore.kind === 'absent' && target.before.nodeKind !== 'missing') ||
      (target.restore.kind === 'symlink' && target.before.nodeKind !== 'symlink')
    ) {
      throw v2Error(
        'SNAPSHOT_CORRUPT',
        `Restore representation does not match before-state: ${target.mutationPath}`,
        snapshot,
        {path: target.mutationPath},
      );
    }
  }
}

async function createRescueSnapshot(
  snapshot: OperationSnapshotV2,
  dataRoot: string,
  restoreOperationId: string,
  sequence: number,
): Promise<OperationSnapshotV2> {
  const id = randomUUID();
  await ensurePrivateDataDirectory(dataRoot, ['backups', id]);
  const targets: SnapshotTargetV2[] = [];
  for (const source of snapshot.targets) {
    if (!source.scope) {
      throw v2Error(
        'SNAPSHOT_CORRUPT',
        `Snapshot target has no scope: ${source.mutationPath}`,
        snapshot,
        {path: source.mutationPath},
      );
    }
    const captured = await captureTargetBefore(dataRoot, id, {
      id: source.id,
      logicalPath: source.logicalPath,
      logicalPaths: [...source.logicalPaths],
      mutationPath: source.mutationPath,
      allowedRoot: source.allowedRoot,
      origin: 'inventory-installation',
      restoreCapability: 'safe',
      ...(source.skillName ? {skillName: source.skillName} : {}),
      scope: source.scope,
    }, {});
    captured.after = source.before;
    targets.push(captured);
  }
  const rescue: OperationSnapshotV2 = {
    schemaVersion: 2,
    id,
    operationId: restoreOperationId,
    operationKind: 'repair',
    sequence,
    createdAt: new Date().toISOString(),
    postStateCapturedAt: new Date().toISOString(),
    phase: 'finalized',
    allowedRoots: [...snapshot.allowedRoots],
    targets,
    restoreCapability: 'safe',
    restoreCapabilityMessages: [],
  };
  await writeOperationSnapshotV2(rescue, dataRoot);
  return rescue;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (caught) {
    if (caught instanceof Error && 'code' in caught && caught.code === 'ENOENT') {
      return false;
    }
    throw caught;
  }
}

interface RestoreStage {
  target: SnapshotTargetV2;
  stagePath?: string;
  quarantinePath: string;
  quarantined: boolean;
  installed: boolean;
}

async function stageRestoreTarget(
  snapshot: OperationSnapshotV2,
  target: SnapshotTargetV2,
  dataRoot: string,
): Promise<RestoreStage> {
  const suffix = randomUUID();
  const stagePath = join(dirname(target.mutationPath), `.skills-console-stage-${suffix}`);
  const quarantinePath = join(
    dirname(target.mutationPath),
    `.skills-console-quarantine-${suffix}`,
  );
  if (target.restore.kind === 'directory' || target.restore.kind === 'file') {
    const backupPath = backupPathForTarget(snapshot, target, dataRoot)!;
    await cp(backupPath, stagePath, {
      recursive: true,
      force: false,
      errorOnExist: true,
      preserveTimestamps: true,
    });
  } else if (target.restore.kind === 'symlink') {
    await symlink(target.restore.linkTarget, stagePath);
  }
  if (target.restore.kind !== 'absent') {
    const staged = await fingerprintFilesystemPath(stagePath);
    if (!fingerprintsEqual(staged, target.before)) {
      await rm(stagePath, {recursive: true, force: true});
      throw v2Error(
        'SNAPSHOT_CORRUPT',
        `Staged restore content failed fingerprint verification: ${target.mutationPath}`,
        snapshot,
        {path: target.mutationPath},
      );
    }
  }
  return {
    target,
    ...(target.restore.kind === 'absent' ? {} : {stagePath}),
    quarantinePath,
    quarantined: false,
    installed: false,
  };
}

async function executePreparedRestore(
  snapshot: OperationSnapshotV2,
  dataRoot: string,
  authorization: VerifiedRestoreAuthorization,
  rescueSnapshotId: string,
  options: PrepareOperationRestoreOptions,
): Promise<RestoreResult> {
  assertDataRootWriteLease(options.lease, dataRoot);
  await assertSnapshotOwnsCurrentRevisions(dataRoot, options.lease, snapshot);
  const verifiedAuthorization = withControlStateAuthorization(snapshot, authorization);
  await preflightV2Snapshot(snapshot, dataRoot, verifiedAuthorization);
  const stages: RestoreStage[] = [];
  try {
    for (const target of snapshot.targets) {
      stages.push(await stageRestoreTarget(snapshot, target, dataRoot));
    }
    // External editors do not participate in the app write lease. Recheck the
    // full post-state immediately before the first target rename.
    await assertSnapshotOwnsCurrentRevisions(dataRoot, options.lease, snapshot);
    await preflightV2Snapshot(snapshot, dataRoot, verifiedAuthorization);
  } catch (caught) {
    await Promise.all(
      stages.flatMap((stage) =>
        stage.stagePath ? [rm(stage.stagePath, {recursive: true, force: true})] : [],
      ),
    );
    throw caught;
  }

  const renamePath = options.renamePath ?? rename;
  try {
    for (const stage of stages) {
      if (await pathExists(stage.target.mutationPath)) {
        await renamePath(stage.target.mutationPath, stage.quarantinePath);
        stage.quarantined = true;
      }
      if (stage.stagePath) {
        await renamePath(stage.stagePath, stage.target.mutationPath);
        stage.installed = true;
      }
    }
    await recordRestoredSnapshotState(
      dataRoot,
      options.lease,
      snapshot,
      options.restoreOperationId,
      options.sequence,
    );
  } catch (caught) {
    let rollbackComplete = true;
    for (const stage of [...stages].reverse()) {
      try {
        if (stage.installed) {
          await rm(stage.target.mutationPath, {recursive: true, force: true});
        }
        if (stage.quarantined) {
          await renamePath(stage.quarantinePath, stage.target.mutationPath);
        }
      } catch {
        rollbackComplete = false;
      }
    }
    await Promise.all(
      stages.flatMap((stage) => [
        ...(stage.stagePath ? [rm(stage.stagePath, {recursive: true, force: true})] : []),
        ...(rollbackComplete
          ? [rm(stage.quarantinePath, {recursive: true, force: true})]
          : []),
      ]),
    ).catch(() => undefined);
    throw v2Error(
      'RESTORE_COMMIT_FAILED',
      rollbackComplete
        ? 'Restore commit failed; target changes were rolled back.'
        : `Restore commit failed and rollback was incomplete. Rescue snapshot: ${rescueSnapshotId}`,
      snapshot,
      {
        rescueSnapshotId,
        rollbackComplete,
        committedPaths: stages
          .filter((stage) => stage.quarantined || stage.installed)
          .map((stage) => stage.target.mutationPath),
        cause: caught instanceof Error ? caught.message : String(caught),
      },
    );
  }

  await Promise.all(
    stages.map((stage) => rm(stage.quarantinePath, {recursive: true, force: true})),
  );
  return {
    snapshotId: snapshot.id,
    restoredEntries: snapshot.targets.filter(
      (target) => target.restore.kind !== 'absent',
    ).length,
    removedCreatedPaths: snapshot.targets.filter(
      (target) => target.restore.kind === 'absent',
    ).length,
    fallbacks: [],
    rescueSnapshotId,
  };
}

export async function prepareOperationSnapshotRestore(
  snapshot: OperationSnapshotV2,
  dataRoot: string,
  authorization: VerifiedRestoreAuthorization,
  options: PrepareOperationRestoreOptions,
): Promise<PreparedOperationRestore> {
  assertDataRootWriteLease(options.lease, dataRoot);
  await assertSnapshotOwnsCurrentRevisions(dataRoot, options.lease, snapshot);
  const verifiedAuthorization = withControlStateAuthorization(snapshot, authorization);
  await preflightV2Snapshot(snapshot, dataRoot, verifiedAuthorization);
  const rescue = await createRescueSnapshot(
    snapshot,
    dataRoot,
    options.restoreOperationId,
    options.sequence,
  );
  return {
    snapshotId: snapshot.id,
    rescueSnapshotId: rescue.id,
    targetPaths: snapshot.targets.map((target) => target.mutationPath),
    execute: () =>
      executePreparedRestore(
        snapshot,
        dataRoot,
        verifiedAuthorization,
        rescue.id,
        options,
      ),
  };
}
