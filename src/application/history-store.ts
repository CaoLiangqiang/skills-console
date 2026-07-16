import {randomUUID} from 'node:crypto';
import {mkdir, readFile, readdir, rename, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

import type {SkillsCommandPlan} from '../adapters/skills-cli/types.js';
import {
  operationRecordFromPlan,
  type OperationRecord,
} from '../domain/operations.js';
import {historyDirectory} from '../platform/data-paths.js';

export async function createHistoryRecord(
  plan: SkillsCommandPlan,
  snapshotId: string,
  dataRoot: string,
): Promise<OperationRecord> {
  const record = operationRecordFromPlan(randomUUID(), snapshotId, plan);
  await saveHistoryRecord(record, dataRoot);
  return record;
}

export async function saveHistoryRecord(
  record: OperationRecord,
  dataRoot: string,
): Promise<void> {
  const directory = historyDirectory(dataRoot);
  await mkdir(directory, {recursive: true});
  const finalPath = join(directory, `${record.id}.json`);
  const temporaryPath = `${finalPath}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  await rename(temporaryPath, finalPath);
}

export async function listHistoryRecords(dataRoot: string): Promise<OperationRecord[]> {
  const directory = historyDirectory(dataRoot);
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return [];
  }
  const records: OperationRecord[] = [];
  for (const name of names.filter((value) => value.endsWith('.json'))) {
    try {
      const record = JSON.parse(await readFile(join(directory, name), 'utf8')) as OperationRecord;
      if (record.schemaVersion === 1) {
        records.push(record);
      }
    } catch {
      // Ignore malformed records and keep the remaining history available.
    }
  }
  return records.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
