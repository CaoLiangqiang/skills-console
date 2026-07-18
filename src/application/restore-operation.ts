import {randomUUID} from 'node:crypto';

import type {Inventory, EnvironmentInfo} from '../domain/types.js';
import type {
  OperationRecord,
  RestoreRecordV2,
  RestoreResult,
} from '../domain/operations.js';
import {OperationError} from '../domain/operation-errors.js';
import {
  loadOperationSnapshot,
  prepareOperationSnapshotRestore,
  restoreOperationSnapshot,
} from './backup-manager.js';
import {
  findSuccessfulRestoreRecord,
  loadHistoryRecord,
  saveHistoryRecordV2,
} from './history-store.js';
import {buildInventory} from './build-inventory.js';
import {skillsLockPath} from '../adapters/filesystem/skills-lock.js';
import type {
  AcquireWriteLockOptions,
  DataRootWriteLease,
} from '../platform/write-lock.js';
import {
  assertDataRootWriteLease,
  withDataRootWriteLease,
} from '../platform/write-lock.js';
import {allocateOperationSequence} from './control-state.js';

export interface RestoreOperationResult {
  restore: RestoreResult;
  inventory: Inventory;
  record: OperationRecord;
  restoreRecord?: RestoreRecordV2;
}

export interface RestoreOperationOptions {
  lease?: DataRootWriteLease;
  lockOptions?: AcquireWriteLockOptions;
}

async function restoreHistoryOperationWithLease(
  record: OperationRecord,
  environment: EnvironmentInfo,
  dataRoot: string,
  lease: DataRootWriteLease,
): Promise<RestoreOperationResult> {
  if (record.status === 'running') {
    throw new Error('Cannot restore an operation that is still marked as running.');
  }
  if (record.status === 'restored') {
    throw new OperationError(
      'RESTORE_ALREADY_APPLIED',
      'This operation has already been restored.',
      {details: {recordId: record.id, snapshotId: record.snapshotId}},
    );
  }
  const priorRestore = await findSuccessfulRestoreRecord(record.id, dataRoot);
  if (priorRestore) {
    throw new OperationError(
      'RESTORE_ALREADY_APPLIED',
      'This operation has already been restored.',
      {
        details: {
          recordId: record.id,
          snapshotId: record.snapshotId,
          restoreRecordId: priorRestore.id,
        },
      },
    );
  }
  const snapshot = await loadOperationSnapshot(record.snapshotId, dataRoot);
  if (snapshot.restoredAt) {
    throw new OperationError(
      'RESTORE_ALREADY_APPLIED',
      'This operation snapshot has already been restored.',
      {details: {recordId: record.id, snapshotId: snapshot.id}},
    );
  }
  if (snapshot.schemaVersion === 1) {
    const restore = await restoreOperationSnapshot(snapshot);
    const inventory = await buildInventory({
      cwd: environment.projectRoot,
      homeDir: environment.homeDir,
    });
    return {restore, inventory, record};
  }

  const currentInventory = await buildInventory({
    cwd: environment.projectRoot,
    homeDir: environment.homeDir,
  });
  const restoreRecordId = randomUUID();
  const sequence = await allocateOperationSequence(dataRoot, lease);
  const restoreRecord: RestoreRecordV2 = {
    schemaVersion: 2,
    id: restoreRecordId,
    recordType: 'restore',
    sequence,
    startedAt: new Date().toISOString(),
    status: 'running',
    restoresRecordIds: [record.id],
    snapshotIds: [snapshot.id],
    safety: 'verified-v2',
    restoredPaths: [],
    conflictPaths: [],
  };
  await saveHistoryRecordV2(restoreRecord, dataRoot);
  try {
    const prepared = await prepareOperationSnapshotRestore(snapshot, dataRoot, {
      roots: currentInventory.roots.filter((root) => root.mutable).map((root) => root.path),
      exactPaths: [
        skillsLockPath(currentInventory.environment, 'project'),
        skillsLockPath(currentInventory.environment, 'user'),
      ],
    }, {
      lease,
      restoreOperationId: restoreRecordId,
      sequence,
    });
    restoreRecord.rescueSnapshotId = prepared.rescueSnapshotId;
    await saveHistoryRecordV2(restoreRecord, dataRoot);
    const restore = await prepared.execute();
    restoreRecord.status = 'succeeded';
    restoreRecord.finishedAt = new Date().toISOString();
    restoreRecord.restoredPaths = prepared.targetPaths;
    await saveHistoryRecordV2(restoreRecord, dataRoot);
    const inventory = await buildInventory({
      cwd: environment.projectRoot,
      homeDir: environment.homeDir,
    });
    return {
      restore,
      inventory,
      record: {...record, status: 'restored'},
      restoreRecord,
    };
  } catch (caught) {
    const rollbackIncomplete =
      caught instanceof OperationError &&
      caught.code === 'RESTORE_COMMIT_FAILED' &&
      caught.details?.rollbackComplete === false;
    restoreRecord.status = rollbackIncomplete ? 'partially-restored' : 'failed';
    restoreRecord.finishedAt = new Date().toISOString();
    restoreRecord.errorCode = caught instanceof OperationError ? caught.code : 'RESTORE_FAILED';
    restoreRecord.error = caught instanceof Error ? caught.message : 'Restore failed.';
    restoreRecord.conflictPaths =
      caught instanceof OperationError && typeof caught.details?.path === 'string'
        ? [caught.details.path]
        : [];
    await saveHistoryRecordV2(restoreRecord, dataRoot);
    throw caught;
  }
}

export async function restoreHistoryOperation(
  record: OperationRecord,
  environment: EnvironmentInfo,
  dataRoot: string,
  options: RestoreOperationOptions = {},
): Promise<RestoreOperationResult> {
  const run = async (lease: DataRootWriteLease) => {
    const currentRecord = await loadHistoryRecord(record.id, dataRoot);
    if (currentRecord.status === 'restored') {
      throw new OperationError(
        'RESTORE_ALREADY_APPLIED',
        'This operation has already been restored.',
        {details: {recordId: currentRecord.id, snapshotId: currentRecord.snapshotId}},
      );
    }
    return restoreHistoryOperationWithLease(currentRecord, environment, dataRoot, lease);
  };

  if (options.lease) {
    assertDataRootWriteLease(options.lease, dataRoot);
    return run(options.lease);
  }

  return withDataRootWriteLease(
    dataRoot,
    {
      operationId: randomUUID(),
      operationKind: 'restore',
      cwd: environment.projectRoot,
    },
    run,
    options.lockOptions,
  );
}
