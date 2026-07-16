import type {Inventory, EnvironmentInfo} from '../domain/types.js';
import type {
  OperationRecord,
  RestoreResult,
} from '../domain/operations.js';
import {
  loadOperationSnapshot,
  restoreOperationSnapshot,
} from './backup-manager.js';
import {saveHistoryRecord} from './history-store.js';
import {buildInventory} from './build-inventory.js';

export interface RestoreOperationResult {
  restore: RestoreResult;
  inventory: Inventory;
  record: OperationRecord;
}

export async function restoreHistoryOperation(
  record: OperationRecord,
  environment: EnvironmentInfo,
  dataRoot: string,
): Promise<RestoreOperationResult> {
  if (record.status === 'running') {
    throw new Error('Cannot restore an operation that is still marked as running.');
  }
  if (record.status === 'restored') {
    throw new Error('This operation has already been restored.');
  }
  const snapshot = await loadOperationSnapshot(record.snapshotId, dataRoot);
  const restore = await restoreOperationSnapshot(snapshot);
  record.status = 'restored';
  record.finishedAt = new Date().toISOString();
  record.verificationMessages = [
    ...record.verificationMessages,
    `Restored ${restore.restoredEntries} backup(s) and removed ${restore.removedCreatedPaths} created path(s).`,
    ...restore.fallbacks,
  ];
  await saveHistoryRecord(record, dataRoot);
  const inventory = await buildInventory({
    cwd: environment.projectRoot,
    homeDir: environment.homeDir,
  });
  return {restore, inventory, record};
}
