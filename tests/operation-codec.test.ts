import {mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, describe, expect, it} from 'vitest';

import {
  listHistoryEntries,
  listHistoryRecords,
} from '../src/application/history-store.js';
import {
  parseHistoryDocument,
  parseSnapshotManifest,
} from '../src/application/operation-codec.js';
import {
  readOperationSnapshotManifest,
  writeOperationSnapshotV2,
} from '../src/application/snapshot-store.js';
import type {OperationSnapshotV2} from '../src/domain/operations.js';
import {historyDirectory} from '../src/platform/data-paths.js';

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, {recursive: true, force: true})));
});

async function temporaryDataRoot(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'skills-console-codec-'));
  temporaryPaths.push(path);
  return path;
}

const missingFingerprint = {
  algorithm: 'sha256-tree-v1' as const,
  nodeKind: 'missing' as const,
  digest: '0'.repeat(64),
  entryCount: 0,
  byteCount: 0,
};

function v2Snapshot(id = 'snapshot-v2'): OperationSnapshotV2 {
  return {
    schemaVersion: 2,
    id,
    operationId: 'operation-v2',
    operationKind: 'install',
    sequence: 1,
    createdAt: '2026-07-18T00:00:00.000Z',
    postStateCapturedAt: '2026-07-18T00:00:01.000Z',
    phase: 'finalized',
    allowedRoots: ['/tmp/project/.agents/skills'],
    targets: [{
      id: 'target-1',
      skillName: 'example',
      scope: 'project',
      logicalPath: '/tmp/project/.agents/skills/example',
      logicalPaths: ['/tmp/project/.agents/skills/example'],
      mutationPath: '/tmp/project/.agents/skills/example',
      allowedRoot: '/tmp/project/.agents/skills',
      before: missingFingerprint,
      after: {...missingFingerprint, nodeKind: 'directory', entryCount: 2},
      restore: {kind: 'absent'},
      restoreCapability: 'safe',
    }],
    restoreCapability: 'safe',
    restoreCapabilityMessages: [],
  };
}

function v1History(id: string) {
  return {
    schemaVersion: 1,
    id,
    kind: 'install',
    status: 'succeeded',
    startedAt: '2026-07-18T00:00:00.000Z',
    finishedAt: '2026-07-18T00:00:01.000Z',
    command: 'skills add owner/repo',
    cwd: '/tmp/project',
    skillNames: ['example'],
    agentIds: ['codex'],
    scope: 'project',
    snapshotId: 'snapshot-v1',
    exitCode: 0,
    verificationStatus: 'verified',
    verificationMessages: [],
    logs: [],
  };
}

function v2History(id: string) {
  return {
    schemaVersion: 2,
    id,
    recordType: 'operation',
    sequence: 2,
    startedAt: '2026-07-18T00:00:02.000Z',
    finishedAt: '2026-07-18T00:00:03.000Z',
    kind: 'remove',
    status: 'succeeded',
    command: 'skills remove example',
    cwd: '/tmp/project',
    skillNames: ['example'],
    agentIds: ['codex'],
    scope: 'project',
    snapshotId: 'snapshot-v2',
    affectedPaths: ['/tmp/project/.agents/skills/example'],
    mutationObserved: true,
    exitCode: 0,
    verificationStatus: 'verified',
    verificationMessages: [],
    logs: [],
  };
}

describe('persisted operation codecs', () => {
  it('reads supported v1 and v2 snapshots without collapsing their schemas', () => {
    const v1 = parseSnapshotManifest(
      JSON.stringify({
        schemaVersion: 1,
        id: 'snapshot-v1',
        operationKind: 'remove',
        createdAt: '2026-07-18T00:00:00.000Z',
        allowedRoots: ['/tmp/project/.agents/skills'],
        entries: [],
        createdPaths: [],
      }),
      '/data/backups/snapshot-v1/snapshot.json',
      'snapshot-v1',
      '/data/backups/snapshot-v1',
    );
    const v2 = parseSnapshotManifest(
      JSON.stringify(v2Snapshot()),
      '/data/backups/snapshot-v2/snapshot.json',
      'snapshot-v2',
      '/data/backups/snapshot-v2',
    );

    expect(v1.kind).toBe('supported');
    expect(v1.kind === 'supported' && v1.snapshot.schemaVersion).toBe(1);
    expect(v2.kind).toBe('supported');
    expect(v2.kind === 'supported' && v2.snapshot.schemaVersion).toBe(2);
  });

  it('distinguishes unsupported schemas from malformed or mismatched documents', () => {
    expect(
      parseSnapshotManifest(
        JSON.stringify({schemaVersion: 99, id: 'future'}),
        '/data/future.json',
        'future',
        '/data/future',
      ),
    ).toMatchObject({kind: 'unsupported', schemaVersion: 99});
    expect(parseSnapshotManifest('{bad', '/data/bad.json', 'bad', '/data/bad')).toMatchObject({
      kind: 'malformed',
    });
    expect(
      parseSnapshotManifest(
        JSON.stringify(v2Snapshot('different-id')),
        '/data/expected.json',
        'expected-id',
        '/data',
      ),
    ).toMatchObject({kind: 'malformed', message: 'Snapshot ID does not match its directory.'});
  });

  it('reads all supported v2 History record types and rejects malformed summaries', () => {
    const profile = {
      schemaVersion: 2,
      id: 'profile-v2',
      recordType: 'profile-apply',
      sequence: 3,
      startedAt: '2026-07-18T00:00:00.000Z',
      status: 'succeeded',
      profile: {name: 'default', path: '/tmp/profile.yml', digest: 'digest'},
      initialDiffDigest: 'initial',
      steps: [],
      finalDiffSummary: {installed: 1},
    };
    const restore = {
      schemaVersion: 2,
      id: 'restore-v2',
      recordType: 'restore',
      sequence: 4,
      startedAt: '2026-07-18T00:00:00.000Z',
      status: 'succeeded',
      restoresRecordIds: ['operation-v2'],
      snapshotIds: ['snapshot-v2'],
      safety: 'verified-v2',
      restoredPaths: ['/tmp/example'],
      conflictPaths: [],
    };

    expect(parseHistoryDocument(JSON.stringify(v2History('operation-v2')), '/h/operation-v2.json', 'operation-v2')).toMatchObject({kind: 'supported'});
    expect(parseHistoryDocument(JSON.stringify(profile), '/h/profile-v2.json', 'profile-v2')).toMatchObject({kind: 'supported'});
    expect(parseHistoryDocument(JSON.stringify(restore), '/h/restore-v2.json', 'restore-v2')).toMatchObject({kind: 'supported'});
    expect(
      parseHistoryDocument(
        JSON.stringify({...profile, finalDiffSummary: {installed: 'one'}}),
        '/h/profile-v2.json',
        'profile-v2',
      ),
    ).toMatchObject({kind: 'malformed'});
  });

  it('retains malformed and future History entries while preserving the v1 UI projection', async () => {
    const dataRoot = await temporaryDataRoot();
    const directory = historyDirectory(dataRoot);
    await mkdir(directory, {recursive: true});
    await writeFile(join(directory, 'legacy.json'), JSON.stringify(v1History('legacy')));
    await writeFile(join(directory, 'modern.json'), JSON.stringify(v2History('modern')));
    await writeFile(join(directory, 'future.json'), JSON.stringify({schemaVersion: 7, id: 'future'}));
    await writeFile(join(directory, 'broken.json'), '{broken');

    const entries = await listHistoryEntries(dataRoot);
    expect(entries.map((entry) => entry.kind).sort()).toEqual([
      'malformed',
      'supported',
      'supported',
      'unsupported',
    ]);
    expect((await listHistoryRecords(dataRoot)).map((record) => record.id)).toEqual(['legacy']);
  });

  it('atomically writes a private v2 manifest and reads it back', async () => {
    const dataRoot = await temporaryDataRoot();
    const snapshot = v2Snapshot();
    await writeOperationSnapshotV2(snapshot, dataRoot);

    const result = await readOperationSnapshotManifest(snapshot.id, dataRoot);
    expect(result).toMatchObject({kind: 'supported'});
    expect(result.kind === 'supported' && result.snapshot).toEqual(snapshot);
    const directory = join(dataRoot, 'backups', snapshot.id);
    expect((await readdir(directory)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect((await stat(join(directory, 'snapshot.json'))).mode & 0o777).toBe(0o600);
    expect(await readFile(join(directory, 'snapshot.json'), 'utf8')).not.toContain('"directory":');
  });
});
