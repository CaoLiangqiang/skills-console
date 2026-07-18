import {EventEmitter} from 'node:events';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {PassThrough} from 'node:stream';

import {afterEach, describe, expect, it} from 'vitest';

import {
  buildInstallPlan,
  buildRemovePlan,
} from '../src/adapters/skills-cli/command-builder.js';
import type {
  SpawnedProcess,
  SpawnProcess,
} from '../src/adapters/skills-cli/executor.js';
import type {SkillsCliRuntime} from '../src/adapters/skills-cli/types.js';
import {
  createOperationSnapshot,
  finalizeOperationSnapshot,
} from '../src/application/backup-manager.js';
import {buildInventory} from '../src/application/build-inventory.js';
import {
  listHistoryEntries,
  listHistoryRecords,
} from '../src/application/history-store.js';
import {restoreHistoryOperation} from '../src/application/restore-operation.js';
import {executeOperation} from '../src/application/skill-operations.js';
import type {OperationSnapshotV2} from '../src/domain/operations.js';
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
  await Promise.all(
    temporaryPaths.splice(0).map((path) => rm(path, {recursive: true, force: true})),
  );
});

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'skills-console-recovery-v2-'));
  temporaryPaths.push(path);
  return path;
}

function fakeSpawn(action: () => Promise<void>): SpawnProcess {
  return () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const emitter = new EventEmitter();
    const handle = emitter as unknown as SpawnedProcess;
    handle.stdout = stdout;
    handle.stderr = stderr;
    handle.kill = () => true;
    queueMicrotask(() => {
      void action()
        .then(() => {
          stdout.end('completed\n');
          stderr.end();
          emitter.emit('close', 0, null);
        })
        .catch((error: Error) => emitter.emit('error', error));
    });
    return handle;
  };
}

async function writeSkill(path: string, content = 'original'): Promise<void> {
  await mkdir(path, {recursive: true});
  await writeFile(
    join(path, 'SKILL.md'),
    `---\nname: recovery-skill\ndescription: ${content}\n---\n`,
  );
}

async function fixture(): Promise<{
  homeDir: string;
  projectRoot: string;
  dataRoot: string;
  target: string;
}> {
  const homeDir = await temporaryDirectory();
  const projectRoot = await temporaryDirectory();
  const dataRoot = join(homeDir, 'data');
  const target = join(projectRoot, '.agents/skills/recovery-skill');
  await mkdir(join(homeDir, '.codex'), {recursive: true});
  await mkdir(join(projectRoot, '.git'), {recursive: true});
  return {homeDir, projectRoot, dataRoot, target};
}

describe('Snapshot v2 recovery', () => {
  it('blocks a restore when a created target was manually edited', async () => {
    const {homeDir, projectRoot, dataRoot, target} = await fixture();
    const plan = buildInstallPlan({
      source: 'owner/repo',
      skillNames: ['recovery-skill'],
      agentIds: ['codex'],
      scope: 'project',
      mode: 'copy',
      cwd: projectRoot,
    }, runtime);
    const result = await executeOperation(plan, {
      homeDir,
      dataRoot,
      spawnProcess: fakeSpawn(() => writeSkill(target)),
    });
    await writeSkill(target, 'manual edit');

    await expect(
      restoreHistoryOperation(result.record, result.inventory.environment, dataRoot),
    ).rejects.toMatchObject({code: 'RESTORE_CONFLICT'});
    expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toContain('manual edit');
    const failedRestore = (await listHistoryEntries(dataRoot)).find(
      (entry) =>
        entry.kind === 'supported' &&
        entry.record.schemaVersion === 2 &&
        entry.record.recordType === 'restore',
    );
    expect(failedRestore).toMatchObject({
      kind: 'supported',
      record: {status: 'failed', conflictPaths: [target]},
    });
  });

  it('blocks a restore when a removed target was recreated', async () => {
    const {homeDir, projectRoot, dataRoot, target} = await fixture();
    await writeSkill(target);
    const plan = buildRemovePlan({
      skillNames: ['recovery-skill'],
      agentIds: ['codex'],
      scope: 'project',
      cwd: projectRoot,
    }, runtime);
    const result = await executeOperation(plan, {
      homeDir,
      dataRoot,
      spawnProcess: fakeSpawn(() => rm(target, {recursive: true, force: true})),
    });
    await writeSkill(target, 'replacement');

    await expect(
      restoreHistoryOperation(result.record, result.inventory.environment, dataRoot),
    ).rejects.toMatchObject({code: 'RESTORE_CONFLICT'});
    expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toContain('replacement');
  });

  it('blocks ABA restore after a later controlled operation recreates identical content', async () => {
    const {homeDir, projectRoot, dataRoot, target} = await fixture();
    const installPlan = buildInstallPlan({
      source: 'owner/repo',
      skillNames: ['recovery-skill'],
      agentIds: ['codex'],
      scope: 'project',
      mode: 'copy',
      cwd: projectRoot,
    }, runtime);
    const removePlan = buildRemovePlan({
      skillNames: ['recovery-skill'],
      agentIds: ['codex'],
      scope: 'project',
      cwd: projectRoot,
    }, runtime);
    const firstInstall = await executeOperation(installPlan, {
      homeDir,
      dataRoot,
      spawnProcess: fakeSpawn(() => writeSkill(target, 'same content')),
    });
    await executeOperation(removePlan, {
      homeDir,
      dataRoot,
      spawnProcess: fakeSpawn(() => rm(target, {recursive: true, force: true})),
    });
    await executeOperation(installPlan, {
      homeDir,
      dataRoot,
      spawnProcess: fakeSpawn(() => writeSkill(target, 'same content')),
    });

    await expect(
      restoreHistoryOperation(
        firstInstall.record,
        firstInstall.inventory.environment,
        dataRoot,
      ),
    ).rejects.toMatchObject({code: 'RESTORE_CONFLICT'});
    expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toContain('same content');
  });

  it('treats the project lockfile as part of the all-or-nothing post-state', async () => {
    const {homeDir, projectRoot, dataRoot, target} = await fixture();
    const lockPath = join(projectRoot, 'skills-lock.json');
    const plan = buildInstallPlan({
      source: 'owner/repo',
      skillNames: ['recovery-skill'],
      agentIds: ['codex'],
      scope: 'project',
      mode: 'copy',
      cwd: projectRoot,
    }, runtime);
    const result = await executeOperation(plan, {
      homeDir,
      dataRoot,
      spawnProcess: fakeSpawn(async () => {
        await writeSkill(target);
        await writeFile(lockPath, '{"operation":true}\n');
      }),
    });
    await writeFile(lockPath, '{"manual":true}\n');

    await expect(
      restoreHistoryOperation(result.record, result.inventory.environment, dataRoot),
    ).rejects.toMatchObject({code: 'RESTORE_CONFLICT'});
    expect(await stat(target)).toBeDefined();
    expect(await readFile(lockPath, 'utf8')).toContain('manual');
  });

  it('rejects a tampered backup before writing any target', async () => {
    const {homeDir, projectRoot, dataRoot, target} = await fixture();
    await writeSkill(target);
    const plan = buildRemovePlan({
      skillNames: ['recovery-skill'],
      agentIds: ['codex'],
      scope: 'project',
      cwd: projectRoot,
    }, runtime);
    const result = await executeOperation(plan, {
      homeDir,
      dataRoot,
      spawnProcess: fakeSpawn(() => rm(target, {recursive: true, force: true})),
    });
    const targetSnapshot = result.snapshot.targets.find(
      (item) => item.mutationPath === target,
    )!;
    expect(targetSnapshot.restore.kind).toBe('directory');
    if (targetSnapshot.restore.kind !== 'directory') {
      throw new Error('Expected a directory backup.');
    }
    await writeFile(
      join(dataRoot, 'backups', result.snapshot.id, targetSnapshot.restore.backupRelativePath, 'SKILL.md'),
      'tampered',
    );

    await expect(
      restoreHistoryOperation(result.record, result.inventory.environment, dataRoot),
    ).rejects.toMatchObject({code: 'RESTORE_BACKUP_TAMPERED'});
    await expect(stat(target)).rejects.toThrow();
  });

  it('rejects a manifest path escape even when the manifest invents its own allowed root', async () => {
    const {homeDir, projectRoot, dataRoot, target} = await fixture();
    const outside = await temporaryDirectory();
    const protectedPath = join(outside, 'protected');
    await writeSkill(protectedPath, 'protected');
    const plan = buildInstallPlan({
      source: 'owner/repo',
      skillNames: ['recovery-skill'],
      agentIds: ['codex'],
      scope: 'project',
      mode: 'copy',
      cwd: projectRoot,
    }, runtime);
    const result = await executeOperation(plan, {
      homeDir,
      dataRoot,
      spawnProcess: fakeSpawn(() => writeSkill(target)),
    });
    const manifestPath = join(dataRoot, 'backups', result.snapshot.id, 'snapshot.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as OperationSnapshotV2;
    manifest.targets[0]!.mutationPath = protectedPath;
    manifest.targets[0]!.logicalPath = protectedPath;
    manifest.targets[0]!.allowedRoot = outside;
    manifest.allowedRoots = [outside];
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    await expect(
      restoreHistoryOperation(result.record, result.inventory.environment, dataRoot),
    ).rejects.toMatchObject({code: 'RESTORE_PATH_UNSAFE'});
    expect(await readFile(join(protectedPath, 'SKILL.md'), 'utf8')).toContain('protected');
  });

  it('keeps the original operation bytes and writes rescue plus independent Restore History', async () => {
    const {homeDir, projectRoot, dataRoot, target} = await fixture();
    const plan = buildInstallPlan({
      source: 'owner/repo',
      skillNames: ['recovery-skill'],
      agentIds: ['codex'],
      scope: 'project',
      mode: 'copy',
      cwd: projectRoot,
    }, runtime);
    const result = await executeOperation(plan, {
      homeDir,
      dataRoot,
      spawnProcess: fakeSpawn(() => writeSkill(target)),
    });
    const operationPath = join(dataRoot, 'history', `${result.record.id}.json`);
    const before = await readFile(operationPath, 'utf8');

    const restored = await restoreHistoryOperation(
      result.record,
      result.inventory.environment,
      dataRoot,
    );

    expect(await readFile(operationPath, 'utf8')).toBe(before);
    expect(restored.restoreRecord).toMatchObject({status: 'succeeded', safety: 'verified-v2'});
    expect(restored.restoreRecord?.rescueSnapshotId).toBeTruthy();
    expect(
      await stat(
        join(dataRoot, 'backups', restored.restoreRecord!.rescueSnapshotId!, 'snapshot.json'),
      ),
    ).toBeDefined();
    await expect(stat(target)).rejects.toThrow();
    expect((await listHistoryRecords(dataRoot))[0]?.status).toBe('restored');
    await expect(
      restoreHistoryOperation(result.record, result.inventory.environment, dataRoot),
    ).rejects.toMatchObject({code: 'RESTORE_ALREADY_APPLIED'});
  });

  it('captures the XDG global lockfile and finalizes a failed command post-state', async () => {
    const {homeDir, projectRoot, dataRoot} = await fixture();
    const xdgState = join(homeDir, 'state');
    const runtimeEnvironment = {
      ...process.env,
      HOME: homeDir,
      XDG_STATE_HOME: xdgState,
    };
    const runtimeWithXdg: SkillsCliRuntime = {
      ...runtime,
      environment: {XDG_STATE_HOME: xdgState},
    };
    const plan = buildRemovePlan({
      skillNames: ['recovery-skill'],
      agentIds: ['codex'],
      scope: 'user',
      cwd: projectRoot,
    }, runtimeWithXdg);
    const inventory = await buildInventory({
      cwd: projectRoot,
      homeDir,
      runtimeEnvironment,
    });
    const lease = await acquireDataRootWriteLease(dataRoot, {
      operationId: 'xdg-lock-test',
      operationKind: 'remove',
      cwd: projectRoot,
    });
    const snapshot = await createOperationSnapshot(
      plan,
      inventory,
      dataRoot,
      runtimeEnvironment,
      {operationId: 'xdg-lock-test', sequence: 1, lease},
    );
    expect(snapshot.targets.some(
      (target) => target.mutationPath === join(xdgState, 'skills', '.skill-lock.json'),
    )).toBe(true);
    await finalizeOperationSnapshot(snapshot, {dataRoot, lease});
    expect(snapshot.phase).toBe('finalized');
    expect((await readdir(join(dataRoot, 'backups', snapshot.id))).sort()).toContain('snapshot.json');
    await lease.release();
  });
});
