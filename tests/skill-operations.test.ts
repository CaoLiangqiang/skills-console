import {EventEmitter} from 'node:events';
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';

import {afterEach, describe, expect, it} from 'vitest';

import {
  buildInstallPlan,
  buildRemovePlan,
  buildUpdatePlan,
} from '../src/adapters/skills-cli/command-builder.js';
import type {
  SpawnedProcess,
  SpawnProcess,
} from '../src/adapters/skills-cli/executor.js';
import type {SkillsCliRuntime} from '../src/adapters/skills-cli/types.js';
import {executeOperation} from '../src/application/skill-operations.js';
import {restoreHistoryOperation} from '../src/application/restore-operation.js';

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
  const path = await mkdtemp(join(tmpdir(), 'skills-console-operation-'));
  temporaryPaths.push(path);
  return path;
}

function fakeSpawn(action: () => Promise<void>, output = 'completed\n'): SpawnProcess {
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
          stdout.end(output);
          stderr.end();
          emitter.emit('close', 0, null);
        })
        .catch((error: Error) => emitter.emit('error', error));
    });
    return handle;
  };
}

async function writeSkill(path: string): Promise<void> {
  await mkdir(path, {recursive: true});
  await writeFile(
    join(path, 'SKILL.md'),
    `---\nname: operation-skill\ndescription: Operation test fixture.\n---\n`,
  );
}

describe('executeOperation', () => {
  it('verifies an installation by rescanning the requested project scope', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const target = join(projectRoot, '.agents/skills/operation-skill');
    const dataRoot = join(homeDir, 'skills-console-data');
    const plan = buildInstallPlan(
      {
        source: 'owner/repo',
        skillNames: ['operation-skill'],
        agentIds: ['codex'],
        scope: 'project',
        mode: 'copy',
        cwd: projectRoot,
      },
      runtime,
    );

    const result = await executeOperation(plan, {
      homeDir,
      dataRoot,
      spawnProcess: fakeSpawn(() => writeSkill(target)),
    });

    expect(result.execution.exitCode).toBe(0);
    expect(result.verification.status).toBe('verified');
    expect(result.inventory.skills.some((skill) => skill.name === 'operation-skill')).toBe(true);
    expect(result.snapshot.createdPaths).toEqual([target]);

    const restored = await restoreHistoryOperation(
      result.record,
      result.inventory.environment,
      dataRoot,
    );
    await expect(stat(target)).rejects.toThrow();
    expect(restored.record.status).toBe('restored');
  });

  it('verifies removal after the fake CLI deletes the selected target', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const target = join(projectRoot, '.agents/skills/operation-skill');
    const dataRoot = join(homeDir, 'skills-console-data');
    await writeSkill(target);
    const plan = buildRemovePlan(
      {
        skillNames: ['operation-skill'],
        agentIds: ['codex'],
        scope: 'project',
        cwd: projectRoot,
      },
      runtime,
    );

    const result = await executeOperation(plan, {
      homeDir,
      dataRoot,
      spawnProcess: fakeSpawn(() => rm(target, {recursive: true, force: true})),
    });

    expect(result.execution.exitCode).toBe(0);
    expect(result.verification.status).toBe('verified');
    expect(result.snapshot.entries).toHaveLength(1);

    const restored = await restoreHistoryOperation(
      result.record,
      result.inventory.environment,
      dataRoot,
    );
    expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toContain('operation-skill');
    expect(restored.restore.restoredEntries).toBe(1);
  });

  it('does not treat an upstream no-op with exit code zero as success', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    await writeSkill(join(projectRoot, '.agents/skills/operation-skill'));
    const plan = buildUpdatePlan(
      {skillNames: ['operation-skill'], scope: 'project', cwd: projectRoot},
      runtime,
    );

    const result = await executeOperation(plan, {
      homeDir,
      spawnProcess: fakeSpawn(
        async () => undefined,
        'No installed skills found matching: operation-skill\n',
      ),
    });

    expect(result.execution.exitCode).toBe(0);
    expect(result.verification.status).toBe('failed');
    expect(result.verification.messages[0]).toMatch(/without changing anything/);
  });
});
