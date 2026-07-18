import {join} from 'node:path';

import type {
  OperationSnapshotV2,
  SnapshotReadResult,
} from '../domain/operations.js';
import {backupsDirectory} from '../platform/data-paths.js';
import {
  assertPrivateDataDirectory,
  atomicWritePrivateFile,
  ensurePrivateDataDirectory,
  readPrivateFile,
} from '../platform/private-store.js';
import {parseSnapshotManifest} from './operation-codec.js';

const persistedIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function isSafePersistedId(value: string): boolean {
  return persistedIdPattern.test(value);
}

export function snapshotDirectory(dataRoot: string, snapshotId: string): string {
  if (!isSafePersistedId(snapshotId)) {
    throw new Error('Invalid persisted snapshot ID.');
  }
  return join(backupsDirectory(dataRoot), snapshotId);
}

export async function readOperationSnapshotManifest(
  snapshotId: string,
  dataRoot: string,
): Promise<SnapshotReadResult> {
  if (!isSafePersistedId(snapshotId)) {
    return {
      kind: 'malformed',
      path: backupsDirectory(dataRoot),
      expectedId: snapshotId,
      message: 'Invalid persisted snapshot ID.',
    };
  }
  const directory = snapshotDirectory(dataRoot, snapshotId);
  const path = join(directory, 'snapshot.json');
  let text: string;
  try {
    await assertPrivateDataDirectory(dataRoot, ['backups', snapshotId]);
    text = await readPrivateFile(directory, 'snapshot.json');
  } catch (caught) {
    return {
      kind: 'malformed',
      path,
      expectedId: snapshotId,
      message: caught instanceof Error ? caught.message : 'Unable to read snapshot manifest.',
    };
  }
  return parseSnapshotManifest(text, path, snapshotId, directory);
}

export async function writeOperationSnapshotV2(
  snapshot: OperationSnapshotV2,
  dataRoot: string,
): Promise<void> {
  const directory = snapshotDirectory(dataRoot, snapshot.id);
  await ensurePrivateDataDirectory(dataRoot, ['backups', snapshot.id]);
  const finalPath = join(directory, 'snapshot.json');
  const serialized = `${JSON.stringify(snapshot, null, 2)}\n`;
  const validation = parseSnapshotManifest(serialized, finalPath, snapshot.id, directory);
  if (
    validation.kind !== 'supported' ||
    validation.snapshot.schemaVersion !== 2
  ) {
    throw new Error(
      validation.kind === 'supported'
        ? 'Snapshot writer only accepts schema v2 manifests.'
        : validation.message,
    );
  }
  await atomicWritePrivateFile(directory, 'snapshot.json', serialized);
}
