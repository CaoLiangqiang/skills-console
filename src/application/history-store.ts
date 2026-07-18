import {randomUUID} from 'node:crypto';
import {readdir} from 'node:fs/promises';
import {join} from 'node:path';

import type {SkillsCommandPlan} from '../adapters/skills-cli/types.js';
import {
  operationRecordFromPlan,
  type HistoryRecordV2,
  type HistoryReadResult,
  type OperationRecord,
  type RestoreRecordV2,
  type SupportedHistoryRecord,
} from '../domain/operations.js';
import {historyDirectory} from '../platform/data-paths.js';
import {
  assertPrivateDataDirectory,
  atomicWritePrivateFile,
  ensurePrivateDataDirectory,
  readPrivateFile,
} from '../platform/private-store.js';
import {parseHistoryDocument} from './operation-codec.js';
import {
  isSafePersistedId,
  readOperationSnapshotManifest,
} from './snapshot-store.js';

export async function createHistoryRecord(
  plan: SkillsCommandPlan,
  snapshotId: string,
  dataRoot: string,
): Promise<OperationRecord> {
  const record = operationRecordFromPlan(randomUUID(), snapshotId, plan);
  await saveHistoryRecord(record, dataRoot);
  return record;
}

async function persistHistoryRecord(
  record: SupportedHistoryRecord,
  dataRoot: string,
): Promise<void> {
  if (!isSafePersistedId(record.id)) {
    throw new Error('Invalid persisted History ID.');
  }
  const directory = await ensurePrivateDataDirectory(dataRoot, ['history']);
  await atomicWritePrivateFile(
    directory,
    `${record.id}.json`,
    `${JSON.stringify(record, null, 2)}\n`,
  );
}

export async function saveHistoryRecord(
  record: OperationRecord,
  dataRoot: string,
): Promise<void> {
  await persistHistoryRecord(record, dataRoot);
}

export async function saveHistoryRecordV2(
  record: HistoryRecordV2,
  dataRoot: string,
): Promise<void> {
  await persistHistoryRecord(record, dataRoot);
}

export async function listHistoryRecords(dataRoot: string): Promise<OperationRecord[]> {
  const entries = await listHistoryEntries(dataRoot);
  const successfulRestores = new Set(
    entries.flatMap((entry) =>
      entry.kind === 'supported' &&
      entry.record.schemaVersion === 2 &&
      entry.record.recordType === 'restore' &&
      entry.record.status === 'succeeded'
        ? entry.record.restoresRecordIds
        : [],
    ),
  );
  const records = entries
    .flatMap((entry) =>
      entry.kind === 'supported' && entry.record.schemaVersion === 1
        ? [entry.record]
        : [],
    );
  const projected = await Promise.all(records.map(async (record): Promise<OperationRecord> => {
    const read = await readOperationSnapshotManifest(record.snapshotId, dataRoot);
    if (read.kind !== 'supported') {
      return {
        ...record,
        ...(successfulRestores.has(record.id)
          ? {status: 'restored' as const}
          : {}),
        restoreSafety: 'unavailable',
        restoreSafetyMessage: read.message,
      };
    }
    const safety =
      read.snapshot.schemaVersion === 2 &&
      read.snapshot.phase === 'finalized' &&
      read.snapshot.restoreCapability === 'safe' &&
      read.snapshot.targets.every(
        (target) => target.after && target.restoreCapability === 'safe',
      )
        ? 'verified-v2' as const
        : read.snapshot.schemaVersion === 1
          ? 'legacy-unverified' as const
          : 'unavailable' as const;
    return {
      ...record,
      ...(successfulRestores.has(record.id)
        ? {status: 'restored' as const}
        : {}),
      ...(read.snapshot.schemaVersion === 2
        ? {snapshotPhase: read.snapshot.phase}
        : {}),
      restoreSafety: safety,
      restoreSafetyMessage:
        safety === 'verified-v2'
          ? 'Verified Snapshot v2 is eligible for conflict-checked restore.'
          : safety === 'legacy-unverified'
            ? 'Legacy snapshot has no verified post-state; automatic restore is disabled.'
            : read.snapshot.schemaVersion === 2
              ? read.snapshot.restoreCapabilityMessages.join(' ') ||
                `Snapshot is ${read.snapshot.phase} and cannot be safely restored.`
              : 'Restore is unavailable.',
    };
  }));
  return projected.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function findSuccessfulRestoreRecord(
  recordId: string,
  dataRoot: string,
): Promise<RestoreRecordV2 | undefined> {
  const entries = await listHistoryEntries(dataRoot);
  return entries.flatMap((entry) =>
    entry.kind === 'supported' &&
    entry.record.schemaVersion === 2 &&
    entry.record.recordType === 'restore' &&
    entry.record.status === 'succeeded' &&
    entry.record.restoresRecordIds.includes(recordId)
      ? [entry.record]
      : [],
  )[0];
}

export async function listHistoryEntries(dataRoot: string): Promise<HistoryReadResult[]> {
  const directory = historyDirectory(dataRoot);
  let names: string[];
  try {
    await assertPrivateDataDirectory(dataRoot, ['history']);
    names = await readdir(directory);
  } catch (caught) {
    if (caught instanceof Error && 'code' in caught && caught.code === 'ENOENT') {
      return [];
    }
    throw caught;
  }
  const entries: HistoryReadResult[] = [];
  for (const name of names.filter((value) => value.endsWith('.json'))) {
    const expectedId = name.slice(0, -'.json'.length);
    const path = join(directory, name);
    if (!isSafePersistedId(expectedId)) {
      entries.push({
        kind: 'malformed',
        path,
        expectedId,
        message: 'History filename does not contain a safe persisted ID.',
      });
      continue;
    }
    try {
      entries.push(parseHistoryDocument(await readPrivateFile(directory, name), path, expectedId));
    } catch (caught) {
      entries.push({
        kind: 'malformed',
        path,
        expectedId,
        message: caught instanceof Error ? caught.message : 'Unable to read History record.',
      });
    }
  }
  return entries.sort((left, right) => {
    const leftTime = left.kind === 'supported' ? left.record.startedAt : '';
    const rightTime = right.kind === 'supported' ? right.record.startedAt : '';
    return rightTime.localeCompare(leftTime) || left.path.localeCompare(right.path);
  });
}

export async function readHistoryEntry(
  recordId: string,
  dataRoot: string,
): Promise<HistoryReadResult> {
  if (!isSafePersistedId(recordId)) {
    return {
      kind: 'malformed',
      path: historyDirectory(dataRoot),
      expectedId: recordId,
      message: 'Invalid persisted History ID.',
    };
  }
  const path = join(historyDirectory(dataRoot), `${recordId}.json`);
  try {
    const directory = await assertPrivateDataDirectory(dataRoot, ['history']);
    return parseHistoryDocument(
      await readPrivateFile(directory, `${recordId}.json`),
      path,
      recordId,
    );
  } catch (caught) {
    return {
      kind: 'malformed',
      path,
      expectedId: recordId,
      message: caught instanceof Error ? caught.message : 'Unable to read History record.',
    };
  }
}

export async function loadHistoryRecord(
  recordId: string,
  dataRoot: string,
): Promise<OperationRecord> {
  const entry = await readHistoryEntry(recordId, dataRoot);
  if (entry.kind !== 'supported') {
    throw new Error(entry.message);
  }
  if (entry.record.schemaVersion !== 1) {
    throw new Error('History record is not a supported v1 operation.');
  }
  return entry.record;
}
