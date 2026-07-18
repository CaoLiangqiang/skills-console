import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, describe, expect, it} from 'vitest';

import {buildRemovePlan} from '../src/adapters/skills-cli/command-builder.js';
import type {SkillsCliRuntime} from '../src/adapters/skills-cli/types.js';
import type {SkillsCommandPlan} from '../src/adapters/skills-cli/types.js';
import {
  createOperationSnapshot,
  finalizeOperationSnapshot,
  prepareOperationSnapshotRestore,
  restoreOperationSnapshot,
} from '../src/application/backup-manager.js';
import {buildInventory} from '../src/application/build-inventory.js';
import {allocateOperationSequence} from '../src/application/control-state.js';
import type {OperationSnapshotV1} from '../src/domain/operations.js';
import type {DataRootWriteLease} from '../src/platform/write-lock.js';
import {acquireDataRootWriteLease} from '../src/platform/write-lock.js';

const temporaryPaths: string[] = [];
const runtime: SkillsCliRuntime = {
  executable: '/fake/npx',
  prefixArgs: [],
  displayPrefix: ['npx', 'skills@1.5.17'],
  environment: {},
  version: '1.5.17',
};

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, {recursive: true, force: true})));
});

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'skills-console-backup-'));
  temporaryPaths.push(path);
  return path;
}

async function writeSkill(path: string, description = 'Linked backup fixture.'): Promise<void> {
  await mkdir(path, {recursive: true});
  await writeFile(
    join(path, 'SKILL.md'),
    `---\nname: linked-skill\ndescription: ${description}\n---\n`,
  );
}

async function preparedDirectoryRestore(
  before: string | undefined,
  after: string | undefined,
  renamePath: typeof rename,
): Promise<{
  target: string;
  root: string;
  dataRoot: string;
  lease: DataRootWriteLease;
  prepared: Awaited<ReturnType<typeof prepareOperationSnapshotRestore>>;
}> {
  const homeDir = await temporaryDirectory();
  const projectRoot = await temporaryDirectory();
  const dataRoot = join(homeDir, 'data');
  const root = join(projectRoot, '.agents/skills');
  const target = join(root, 'linked-skill');
  await mkdir(join(homeDir, '.codex'), {recursive: true});
  await mkdir(join(projectRoot, '.git'), {recursive: true});
  await mkdir(root, {recursive: true});
  if (before) {
    await writeSkill(target, before);
  }
  const inventory = await buildInventory({cwd: projectRoot, homeDir});
  const plan: SkillsCommandPlan = {
    kind: 'repair',
    executable: 'internal-restore-test',
    args: [],
    cwd: projectRoot,
    environment: {},
    displayCommand: 'internal restore test',
    mutatesFilesystem: true,
    skillNames: ['linked-skill'],
    agentIds: ['codex'],
    scope: 'project',
    source: undefined,
    requestedMode: undefined,
  };
  const lease = await acquireDataRootWriteLease(dataRoot, {
    operationId: 'restore-fault-test',
    operationKind: 'repair',
    cwd: projectRoot,
  });
  const operationSequence = await allocateOperationSequence(dataRoot, lease);
  const snapshot = await createOperationSnapshot(plan, inventory, dataRoot, {}, {
    operationId: 'restore-fault-source',
    sequence: operationSequence,
    lease,
    targets: [{
      path: target,
      allowedRoot: root,
      logicalPath: target,
      skillName: 'linked-skill',
      scope: 'project',
    }],
  });
  if (after) {
    await writeSkill(target, after);
  } else {
    await rm(target, {recursive: true, force: true});
  }
  await finalizeOperationSnapshot(snapshot, {dataRoot, lease});
  const restoreSequence = await allocateOperationSequence(dataRoot, lease);
  const prepared = await prepareOperationSnapshotRestore(
    snapshot,
    dataRoot,
    {roots: [root], exactPaths: []},
    {
      lease,
      restoreOperationId: 'restore-fault-operation',
      sequence: restoreSequence,
      renamePath,
    },
  );
  return {target, root, dataRoot, lease, prepared};
}

describe('backup manager', () => {
  it('restores a removed symlink node without following its missing target', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const sourceRoot = await temporaryDirectory();
    const dataRoot = join(homeDir, 'data');
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const source = join(sourceRoot, 'linked-skill');
    const link = join(projectRoot, '.agents/skills/linked-skill');
    await writeSkill(source);
    await mkdir(join(projectRoot, '.agents/skills'), {recursive: true});
    await symlink(source, link, 'dir');
    const inventory = await buildInventory({cwd: projectRoot, homeDir});
    const plan = buildRemovePlan(
      {
        skillNames: ['linked-skill'],
        agentIds: ['codex'],
        scope: 'project',
        cwd: projectRoot,
      },
      runtime,
    );
    const lease = await acquireDataRootWriteLease(dataRoot, {
      operationId: 'backup-symlink-test',
      operationKind: 'remove',
      cwd: projectRoot,
    });
    const snapshot = await createOperationSnapshot(plan, inventory, dataRoot, {}, {
      operationId: 'backup-symlink-test',
      sequence: 1,
      lease,
    });
    await rm(link, {force: true});
    await rm(source, {recursive: true, force: true});
    await finalizeOperationSnapshot(snapshot, {dataRoot, lease});

    const prepared = await prepareOperationSnapshotRestore(snapshot, dataRoot, {
      roots: [join(projectRoot, '.agents/skills')],
      exactPaths: [join(projectRoot, 'skills-lock.json')],
    }, {
      lease,
      restoreOperationId: 'restore-symlink-test',
      sequence: 2,
    });
    await prepared.execute();

    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readlink(link)).toBe(source);
    await expect(stat(source)).rejects.toThrow();
    await lease.release();
  });

  it('refuses to remove a created path outside recorded roots', async () => {
    const root = await temporaryDirectory();
    const outside = await temporaryDirectory();
    const protectedFile = join(outside, 'keep.txt');
    await writeFile(protectedFile, 'keep');
    const snapshot: OperationSnapshotV1 = {
      schemaVersion: 1,
      id: 'unsafe-snapshot',
      operationKind: 'install',
      createdAt: new Date().toISOString(),
      restoredAt: undefined,
      directory: root,
      allowedRoots: [join(root, 'skills')],
      entries: [],
      createdPaths: [outside],
    };

    await expect(restoreOperationSnapshot(snapshot)).rejects.toThrow(/outside recorded Skill roots/);
    expect(await readFile(protectedFile, 'utf8')).toBe('keep');
  });

  it('does not delete an untouched target when its first quarantine rename fails', async () => {
    const fixture = await preparedDirectoryRestore(
      undefined,
      'created by operation',
      async () => {
        throw new Error('injected first rename failure');
      },
    );
    try {
      await expect(fixture.prepared.execute()).rejects.toMatchObject({
        code: 'RESTORE_COMMIT_FAILED',
        details: {rollbackComplete: true, committedPaths: []},
      });
      expect(await readFile(join(fixture.target, 'SKILL.md'), 'utf8')).toContain(
        'created by operation',
      );
    } finally {
      await fixture.lease.release();
    }
  });

  it('rolls back a quarantined target when installing staged content fails', async () => {
    let renameCalls = 0;
    const fixture = await preparedDirectoryRestore(
      'before operation',
      'after operation',
      async (source, destination) => {
        renameCalls += 1;
        if (renameCalls === 2) {
          throw new Error('injected stage rename failure');
        }
        await rename(source, destination);
      },
    );
    try {
      await expect(fixture.prepared.execute()).rejects.toMatchObject({
        code: 'RESTORE_COMMIT_FAILED',
        details: {rollbackComplete: true, committedPaths: [fixture.target]},
      });
      expect(await readFile(join(fixture.target, 'SKILL.md'), 'utf8')).toContain(
        'after operation',
      );
    } finally {
      await fixture.lease.release();
    }
  });

  it('preserves quarantine and rescue evidence when automatic rollback fails', async () => {
    let renameCalls = 0;
    const fixture = await preparedDirectoryRestore(
      'before operation',
      'after operation',
      async (source, destination) => {
        renameCalls += 1;
        if (renameCalls >= 2) {
          throw new Error('injected rollback failure');
        }
        await rename(source, destination);
      },
    );
    try {
      await expect(fixture.prepared.execute()).rejects.toMatchObject({
        code: 'RESTORE_COMMIT_FAILED',
        details: {
          rollbackComplete: false,
          rescueSnapshotId: fixture.prepared.rescueSnapshotId,
        },
      });
      await expect(stat(fixture.target)).rejects.toThrow();
      const quarantine = (await readdir(fixture.root)).find((name) =>
        name.startsWith('.skills-console-quarantine-'),
      );
      expect(quarantine).toBeTruthy();
      expect(
        await readFile(join(fixture.root, quarantine!, 'SKILL.md'), 'utf8'),
      ).toContain('after operation');
      expect(
        await stat(
          join(
            fixture.dataRoot,
            'backups',
            fixture.prepared.rescueSnapshotId,
            'snapshot.json',
          ),
        ),
      ).toBeDefined();
    } finally {
      await fixture.lease.release();
    }
  });
});
