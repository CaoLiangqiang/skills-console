import {dirname, isAbsolute, relative, resolve} from 'node:path';

import type {OperationSnapshotV2} from '../domain/operations.js';
import {OperationError} from '../domain/operation-errors.js';
import {controlStatePath} from '../platform/data-paths.js';
import {
  atomicWritePrivateFile,
  ensurePrivateDataDirectory,
  readPrivateFile,
} from '../platform/private-store.js';
import type {DataRootWriteLease} from '../platform/write-lock.js';
import {assertDataRootWriteLease} from '../platform/write-lock.js';

interface PathRevisionV1 {
  canonicalPath: string;
  revision: number;
  lastOperationId: string;
  fingerprintDigest: string;
}

interface ControlStateV1 {
  schemaVersion: 1;
  nextSequence: number;
  paths: Record<string, PathRevisionV1>;
}

function isContained(root: string, target: string): boolean {
  const relativePath = relative(resolve(root), resolve(target));
  return Boolean(relativePath) &&
    !relativePath.startsWith('..') &&
    !isAbsolute(relativePath);
}

function pathsOverlap(left: string, right: string): boolean {
  const normalizedLeft = resolve(left);
  const normalizedRight = resolve(right);
  return normalizedLeft === normalizedRight ||
    isContained(normalizedLeft, normalizedRight) ||
    isContained(normalizedRight, normalizedLeft);
}

function initialState(): ControlStateV1 {
  return {schemaVersion: 1, nextSequence: 1, paths: {}};
}

function parseState(value: unknown): ControlStateV1 | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const state = value as Partial<ControlStateV1>;
  if (
    state.schemaVersion !== 1 ||
    !Number.isSafeInteger(state.nextSequence) ||
    state.nextSequence! < 1 ||
    !state.paths ||
    typeof state.paths !== 'object' ||
    Array.isArray(state.paths)
  ) {
    return undefined;
  }
  for (const [key, revision] of Object.entries(state.paths)) {
    if (
      !key ||
      !revision ||
      typeof revision !== 'object' ||
      typeof revision.canonicalPath !== 'string' ||
      !Number.isSafeInteger(revision.revision) ||
      revision.revision < 1 ||
      typeof revision.lastOperationId !== 'string' ||
      typeof revision.fingerprintDigest !== 'string'
    ) {
      return undefined;
    }
  }
  return state as ControlStateV1;
}

async function readState(dataRoot: string): Promise<ControlStateV1> {
  const path = controlStatePath(dataRoot);
  try {
    await ensurePrivateDataDirectory(dataRoot);
    const parsed = parseState(JSON.parse(await readPrivateFile(dataRoot, 'state.json')) as unknown);
    if (!parsed) {
      throw new Error('Invalid control state document.');
    }
    return parsed;
  } catch (caught) {
    if (caught instanceof Error && 'code' in caught && caught.code === 'ENOENT') {
      return initialState();
    }
    throw new OperationError(
      'SNAPSHOT_CORRUPT',
      'Skills Console control state is missing, unsafe, or malformed.',
      {cause: caught, details: {path}},
    );
  }
}

async function writeState(dataRoot: string, state: ControlStateV1): Promise<void> {
  await ensurePrivateDataDirectory(dataRoot);
  await atomicWritePrivateFile(
    dirname(controlStatePath(dataRoot)),
    'state.json',
    `${JSON.stringify(state, null, 2)}\n`,
  );
}

export async function allocateOperationSequence(
  dataRoot: string,
  lease: DataRootWriteLease,
): Promise<number> {
  assertDataRootWriteLease(lease, dataRoot);
  lease.assertHealthy();
  const state = await readState(dataRoot);
  const sequence = state.nextSequence;
  state.nextSequence += 1;
  await writeState(dataRoot, state);
  return sequence;
}

export async function recordFinalizedSnapshotState(
  dataRoot: string,
  lease: DataRootWriteLease,
  snapshot: OperationSnapshotV2,
): Promise<void> {
  assertDataRootWriteLease(lease, dataRoot);
  lease.assertHealthy();
  if (snapshot.phase !== 'finalized') {
    return;
  }
  const state = await readState(dataRoot);
  for (const target of snapshot.targets) {
    if (!target.after) {
      continue;
    }
    state.paths[target.id] = {
      canonicalPath: target.mutationPath,
      revision: snapshot.sequence,
      lastOperationId: snapshot.operationId,
      fingerprintDigest: target.after.digest,
    };
  }
  await writeState(dataRoot, state);
}

export async function assertSnapshotOwnsCurrentRevisions(
  dataRoot: string,
  lease: DataRootWriteLease,
  snapshot: OperationSnapshotV2,
): Promise<void> {
  assertDataRootWriteLease(lease, dataRoot);
  lease.assertHealthy();
  const state = await readState(dataRoot);
  for (const target of snapshot.targets) {
    if (!target.after) {
      throw new OperationError(
        'SNAPSHOT_CORRUPT',
        `Snapshot target has no finalized control-state fingerprint: ${target.mutationPath}`,
        {details: {snapshotId: snapshot.id, path: target.mutationPath}},
      );
    }
    const overlapping = Object.values(state.paths).filter((revision) =>
      pathsOverlap(revision.canonicalPath, target.mutationPath),
    );
    const ownedRevision = overlapping.find(
      (revision) =>
        resolve(revision.canonicalPath) === resolve(target.mutationPath) &&
        revision.revision === snapshot.sequence &&
        revision.lastOperationId === snapshot.operationId,
    );
    const superseding = overlapping
      .filter(
        (revision) =>
          revision.revision > snapshot.sequence ||
          (
            revision.revision === snapshot.sequence &&
            revision.lastOperationId !== snapshot.operationId
          ),
      )
      .sort((left, right) => right.revision - left.revision)[0];
    if (superseding) {
      throw new OperationError(
        'RESTORE_CONFLICT',
        `Restore conflict: a later Skills Console operation changed an overlapping path: ${superseding.canonicalPath}`,
        {
          details: {
            snapshotId: snapshot.id,
            path: target.mutationPath,
            expectedSequence: snapshot.sequence,
            expectedOperationId: snapshot.operationId,
            conflictingPath: superseding.canonicalPath,
            conflictingSequence: superseding.revision,
            conflictingOperationId: superseding.lastOperationId,
          },
        },
      );
    }
    if (!ownedRevision) {
      throw new OperationError(
        'RESTORE_PATH_UNSAFE',
        `Snapshot target is not authorized by its finalized control-state revision: ${target.mutationPath}`,
        {
          details: {
            snapshotId: snapshot.id,
            path: target.mutationPath,
            expectedSequence: snapshot.sequence,
            expectedOperationId: snapshot.operationId,
          },
        },
      );
    }
    if (ownedRevision.fingerprintDigest !== target.after.digest) {
      throw new OperationError(
        'SNAPSHOT_CORRUPT',
        `Snapshot post-state does not match its finalized control-state fingerprint: ${target.mutationPath}`,
        {
          details: {
            snapshotId: snapshot.id,
            path: target.mutationPath,
            expected: ownedRevision.fingerprintDigest,
            actual: target.after.digest,
          },
        },
      );
    }
  }
}

export async function recordRestoredSnapshotState(
  dataRoot: string,
  lease: DataRootWriteLease,
  snapshot: OperationSnapshotV2,
  restoreOperationId: string,
  sequence: number,
): Promise<void> {
  assertDataRootWriteLease(lease, dataRoot);
  lease.assertHealthy();
  const state = await readState(dataRoot);
  for (const target of snapshot.targets) {
    for (const [key, revision] of Object.entries(state.paths)) {
      if (pathsOverlap(revision.canonicalPath, target.mutationPath)) {
        delete state.paths[key];
      }
    }
    state.paths[target.id] = {
      canonicalPath: target.mutationPath,
      revision: sequence,
      lastOperationId: restoreOperationId,
      fingerprintDigest: target.before.digest,
    };
  }
  await writeState(dataRoot, state);
}
