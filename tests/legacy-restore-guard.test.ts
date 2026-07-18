import {cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, describe, expect, it} from 'vitest';

import {restoreOperationSnapshot} from '../src/application/backup-manager.js';
import {restoreHistoryOperation} from '../src/application/restore-operation.js';
import type {OperationRecord, OperationSnapshot} from '../src/domain/operations.js';
import {OperationError} from '../src/domain/operation-errors.js';
import type {EnvironmentInfo} from '../src/domain/types.js';

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, {recursive: true, force: true})));
});

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'skills-console-legacy-restore-'));
  temporaryPaths.push(path);
  return path;
}

async function expectOperationCode(promise: Promise<unknown>, code: string): Promise<OperationError> {
  try {
    await promise;
    throw new Error(`Expected ${code}.`);
  } catch (caught) {
    expect(caught).toBeInstanceOf(OperationError);
    expect((caught as OperationError).code).toBe(code);
    return caught as OperationError;
  }
}

async function safeLegacyFixture(): Promise<{
  snapshot: OperationSnapshot;
  target: string;
  manifestPath: string;
}> {
  const root = await temporaryDirectory();
  const allowedRoot = join(root, 'skills');
  const snapshotDirectory = join(root, 'backups', 'legacy-snapshot');
  const backupPath = join(snapshotDirectory, 'content', 'entry-1');
  const target = join(allowedRoot, 'example');
  await mkdir(target, {recursive: true});
  await mkdir(backupPath, {recursive: true});
  await writeFile(join(target, 'SKILL.md'), 'mutated target');
  await writeFile(join(backupPath, 'SKILL.md'), 'original backup');
  const snapshot: OperationSnapshot = {
    schemaVersion: 1,
    id: 'legacy-snapshot',
    operationKind: 'update',
    createdAt: '2026-07-18T00:00:00.000Z',
    restoredAt: undefined,
    directory: snapshotDirectory,
    allowedRoots: [allowedRoot],
    entries: [{
      id: 'entry-1',
      skillName: 'example',
      originalPath: target,
      realPath: target,
      backupRelativePath: join('content', 'entry-1'),
      linkKind: 'directory',
      linkTarget: undefined,
      scope: 'project',
    }],
    createdPaths: [],
  };
  const manifestPath = join(snapshotDirectory, 'snapshot.json');
  await writeFile(manifestPath, `${JSON.stringify(snapshot, null, 2)}\n`);
  return {snapshot, target, manifestPath};
}

describe('legacy v1 restore guard', () => {
  it('preflights a valid backup, then rejects it as legacy-unverified with zero writes', async () => {
    const {snapshot, target, manifestPath} = await safeLegacyFixture();
    const manifestBefore = await readFile(manifestPath, 'utf8');

    const error = await expectOperationCode(
      restoreOperationSnapshot(snapshot),
      'SNAPSHOT_LEGACY_UNVERIFIED',
    );

    expect(error.details).toMatchObject({targetCount: 1, backupCount: 1});
    expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('mutated target');
    expect(await readFile(manifestPath, 'utf8')).toBe(manifestBefore);
    expect(snapshot.restoredAt).toBeUndefined();
  });

  it('rejects an out-of-root target before touching it', async () => {
    const {snapshot} = await safeLegacyFixture();
    const outside = await temporaryDirectory();
    const protectedFile = join(outside, 'keep.txt');
    await writeFile(protectedFile, 'keep');
    snapshot.createdPaths = [outside];

    await expectOperationCode(restoreOperationSnapshot(snapshot), 'RESTORE_PATH_UNSAFE');
    expect(await readFile(protectedFile, 'utf8')).toBe('keep');
  });

  it('does not inspect mutable parents before rejecting a legacy snapshot', async () => {
    const {snapshot} = await safeLegacyFixture();
    const outside = await temporaryDirectory();
    const link = join(snapshot.allowedRoots[0]!, 'escape');
    await symlink(outside, link, 'dir');
    snapshot.createdPaths = [join(link, 'do-not-delete')];
    await writeFile(join(outside, 'do-not-delete'), 'keep');

    await expectOperationCode(restoreOperationSnapshot(snapshot), 'SNAPSHOT_LEGACY_UNVERIFIED');
    expect(await readFile(join(outside, 'do-not-delete'), 'utf8')).toBe('keep');
  });

  it('does not let a missing recorded root mask the legacy safety error', async () => {
    const {snapshot, target} = await safeLegacyFixture();
    await rm(snapshot.allowedRoots[0]!, {recursive: true, force: true});

    await expectOperationCode(
      restoreOperationSnapshot(snapshot),
      'SNAPSHOT_LEGACY_UNVERIFIED',
    );
    await expect(readFile(join(target, 'SKILL.md'), 'utf8')).rejects.toThrow();
  });

  it('rejects missing backup content before changing another target', async () => {
    const {snapshot, target} = await safeLegacyFixture();
    await rm(join(snapshot.directory, snapshot.entries[0]!.backupRelativePath), {
      recursive: true,
      force: true,
    });

    await expectOperationCode(restoreOperationSnapshot(snapshot), 'SNAPSHOT_CORRUPT');
    expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('mutated target');
  });

  it('keeps History and target state unchanged when v1 restore is requested', async () => {
    const {snapshot, target} = await safeLegacyFixture();
    const dataRoot = await temporaryDirectory();
    const persistedSnapshotDirectory = join(dataRoot, 'backups', snapshot.id);
    await cp(snapshot.directory, persistedSnapshotDirectory, {recursive: true});
    const record: OperationRecord = {
      schemaVersion: 1,
      id: 'history-v1',
      kind: 'update',
      status: 'succeeded',
      startedAt: '2026-07-18T00:00:00.000Z',
      finishedAt: '2026-07-18T00:00:01.000Z',
      command: 'skills update example',
      cwd: snapshot.allowedRoots[0]!,
      skillNames: ['example'],
      agentIds: ['codex'],
      scope: 'project',
      snapshotId: snapshot.id,
      exitCode: 0,
      verificationStatus: 'verified',
      verificationMessages: [],
      logs: [],
      error: undefined,
    };
    const historyDirectory = join(dataRoot, 'history');
    const historyPath = join(historyDirectory, `${record.id}.json`);
    await mkdir(historyDirectory, {recursive: true});
    await writeFile(historyPath, `${JSON.stringify(record, null, 2)}\n`);
    const historyBefore = await readFile(historyPath, 'utf8');
    const environment: EnvironmentInfo = {
      cwd: record.cwd,
      projectRoot: record.cwd,
      homeDir: dataRoot,
      platform: process.platform,
      release: '',
      isWsl: false,
      nodeVersion: process.version,
    };

    await expectOperationCode(
      restoreHistoryOperation(record, environment, dataRoot),
      'SNAPSHOT_LEGACY_UNVERIFIED',
    );
    expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toBe('mutated target');
    expect(await readFile(historyPath, 'utf8')).toBe(historyBefore);
  });
});
