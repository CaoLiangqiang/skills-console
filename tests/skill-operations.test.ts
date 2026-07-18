import {EventEmitter} from 'node:events';
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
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
import {buildInventory} from '../src/application/build-inventory.js';
import {executeOperation} from '../src/application/skill-operations.js';
import {restoreHistoryOperation} from '../src/application/restore-operation.js';
import {OperationError} from '../src/domain/operation-errors.js';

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

async function writeSkill(path: string, name = 'operation-skill'): Promise<void> {
  await mkdir(path, {recursive: true});
  await writeFile(
    join(path, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Operation test fixture.\n---\n`,
  );
}

async function writeProjectLock(
  projectRoot: string,
  source: string,
  skillName = 'operation-skill',
): Promise<void> {
  await writeFile(
    join(projectRoot, 'skills-lock.json'),
    JSON.stringify({version: 3, skills: {[skillName]: {source}}}),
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
    expect(result.verification.status).toBe('indeterminate');
    expect(result.inventory.skills.some((skill) => skill.name === 'operation-skill')).toBe(true);
    expect(
      result.snapshot.targets.find((item) => item.mutationPath === target),
    ).toMatchObject({
      before: {nodeKind: 'missing'},
      after: {nodeKind: 'directory'},
    });

    const restored = await restoreHistoryOperation(
      result.record,
      result.inventory.environment,
      dataRoot,
    );
    await expect(stat(target)).rejects.toThrow();
    expect(restored.record.status).toBe('restored');
    expect(restored.restoreRecord?.status).toBe('succeeded');
  });

  it('does not persist source credentials in verification messages or History', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const dataRoot = join(homeDir, 'skills-console-data');
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const target = join(projectRoot, '.agents/skills/operation-skill');
    const plan = buildInstallPlan(
      {
        source:
          'https://request-user:request-secret@example.com/Team/Requested.git?token=request-token',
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
      spawnProcess: fakeSpawn(async () => {
        await writeSkill(target);
        await writeProjectLock(
          projectRoot,
          'https://installed-user:installed-secret@example.com/Team/Other.git?token=installed-token',
        );
      }),
    });
    const persisted = await readFile(
      join(dataRoot, 'history', `${result.record.id}.json`),
      'utf8',
    );

    expect(result.verification.status).toBe('failed');
    expect(result.verification.messages[0]).toContain('Source mismatch');
    expect(result.verification.messages.join(' ')).not.toMatch(
      /request-secret|request-token|installed-secret|installed-token/,
    );
    expect(persisted).not.toMatch(
      /request-secret|request-token|installed-secret|installed-token/,
    );
  });

  it('reloads History inside the lease and rejects a repeated v2 restore', async () => {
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
    const firstRecord = structuredClone(result.record);
    const staleSecondRecord = structuredClone(result.record);

    await restoreHistoryOperation(firstRecord, result.inventory.environment, dataRoot);
    await writeSkill(target);
    await expect(
      restoreHistoryOperation(staleSecondRecord, result.inventory.environment, dataRoot),
    ).rejects.toMatchObject({code: 'RESTORE_ALREADY_APPLIED'});
    expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toContain('operation-skill');
  });

  it('rejects a stale operation plan after inventory changes while waiting for the lease', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const inventoryBefore = await buildInventory({cwd: projectRoot, homeDir});
    const target = join(projectRoot, '.agents/skills/operation-skill');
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
    await writeSkill(
      join(projectRoot, '.agents/skills/unexpected-skill'),
      'unexpected-skill',
    );
    let spawned = false;

    try {
      await executeOperation(plan, {
        homeDir,
        inventoryBefore,
        spawnProcess: fakeSpawn(async () => {
          spawned = true;
        }),
      });
      throw new Error('Expected stale operation rejection.');
    } catch (caught) {
      expect(caught).toBeInstanceOf(OperationError);
      expect((caught as OperationError).code).toBe('OPERATION_PLAN_STALE');
    }

    expect(spawned).toBe(false);
    await expect(stat(target)).rejects.toThrow();
  });

  it('fails installation verification when any selected Agent target is missing', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(homeDir, '.claude'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const target = join(projectRoot, '.agents/skills/operation-skill');
    const plan = buildInstallPlan(
      {
        source: 'owner/repo',
        skillNames: ['operation-skill'],
        agentIds: ['codex', 'claude-code'],
        scope: 'project',
        mode: 'copy',
        cwd: projectRoot,
      },
      runtime,
    );

    const result = await executeOperation(plan, {
      homeDir,
      spawnProcess: fakeSpawn(() => writeSkill(target)),
    });

    expect(result.verification.status).toBe('failed');
    expect(result.verification.messages[0]).toContain(
      'operation-skill for claude-code (project)',
    );
  });

  it('accepts one shared installation for multiple Agents that use the same root', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(homeDir, '.gemini'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const target = join(projectRoot, '.agents/skills/operation-skill');
    const plan = buildInstallPlan(
      {
        source: 'owner/repo',
        skillNames: ['operation-skill'],
        agentIds: ['codex', 'gemini-cli'],
        scope: 'project',
        mode: 'copy',
        cwd: projectRoot,
      },
      runtime,
    );

    const result = await executeOperation(plan, {
      homeDir,
      spawnProcess: fakeSpawn(() => writeSkill(target)),
    });

    expect(result.inventory.installations).toHaveLength(1);
    expect(result.inventory.installations[0]?.agentIds).toEqual(['codex', 'gemini-cli']);
    expect(result.verification.status).toBe('indeterminate');
  });

  it('verifies every Skill and Agent in a multi-target installation', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(homeDir, '.claude'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const plan = buildInstallPlan(
      {
        source: 'owner/repo',
        skillNames: ['operation-skill', 'second-skill'],
        agentIds: ['codex', 'claude-code'],
        scope: 'project',
        mode: 'copy',
        cwd: projectRoot,
      },
      runtime,
    );

    const result = await executeOperation(plan, {
      homeDir,
      spawnProcess: fakeSpawn(async () => {
        await Promise.all([
          writeSkill(join(projectRoot, '.agents/skills/operation-skill')),
          writeSkill(join(projectRoot, '.claude/skills/operation-skill')),
          writeSkill(join(projectRoot, '.agents/skills/second-skill'), 'second-skill'),
        ]);
      }),
    });

    expect(result.verification.status).toBe('failed');
    expect(result.verification.messages[0]).toContain(
      'second-skill for claude-code (project)',
    );
  });

  it('does not let a mutable installation in the wrong scope satisfy verification', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    await writeSkill(join(homeDir, '.codex/skills/operation-skill'));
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
      spawnProcess: fakeSpawn(async () => undefined),
    });

    expect(result.verification.status).toBe('failed');
    expect(result.verification.messages[0]).toContain('operation-skill for codex (project)');
  });

  it('does not let a legacy same-scope root satisfy the pinned install target', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    await writeSkill(join(projectRoot, '.codex/skills/operation-skill'));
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
      spawnProcess: fakeSpawn(async () => undefined),
    });

    expect(result.inventory.installations.some((item) => item.rootKind === 'agent')).toBe(true);
    expect(result.verification.status).toBe('failed');
    expect(result.verification.messages[0]).toContain(
      join(projectRoot, '.agents/skills/operation-skill'),
    );
  });

  it('does not let a read-only system copy satisfy installation verification', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    await writeSkill(join(homeDir, '.codex/skills/.system/operation-skill'));
    const plan = buildInstallPlan(
      {
        source: 'owner/repo',
        skillNames: ['operation-skill'],
        agentIds: ['codex'],
        scope: 'user',
        mode: 'copy',
        cwd: projectRoot,
      },
      runtime,
    );

    const result = await executeOperation(plan, {
      homeDir,
      spawnProcess: fakeSpawn(async () => undefined),
    });

    expect(
      result.inventory.installations.find(
        (installation) => installation.skillName === 'operation-skill',
      )?.mutable,
    ).toBe(false);
    expect(result.verification.status).toBe('failed');
    expect(result.verification.messages[0]).toContain(
      'operation-skill for codex (user)',
    );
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
    expect(
      result.snapshot.targets.find((item) => item.mutationPath === target),
    ).toMatchObject({
      before: {nodeKind: 'directory'},
      after: {nodeKind: 'missing'},
    });

    const restored = await restoreHistoryOperation(
      result.record,
      result.inventory.environment,
      dataRoot,
    );
    expect(await readFile(join(target, 'SKILL.md'), 'utf8')).toContain('operation-skill');
    expect(restored.record.status).toBe('restored');
  });

  it('blocks partial removal when a selected canonical target is shared', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await Promise.all([
      mkdir(join(homeDir, '.codex'), {recursive: true}),
      mkdir(join(homeDir, '.claude'), {recursive: true}),
      mkdir(join(projectRoot, '.git'), {recursive: true}),
    ]);
    const canonical = join(projectRoot, '.agents/skills/operation-skill');
    const claudeTarget = join(projectRoot, '.claude/skills/operation-skill');
    await writeSkill(canonical);
    await mkdir(join(projectRoot, '.claude/skills'), {recursive: true});
    await symlink(canonical, claudeTarget);
    const before = await buildInventory({cwd: projectRoot, homeDir});
    const plan = buildRemovePlan(
      {
        skillNames: ['operation-skill'],
        agentIds: ['codex'],
        scope: 'project',
        cwd: projectRoot,
      },
      runtime,
    );
    let spawned = false;

    await expect(
      executeOperation(plan, {
        homeDir,
        inventoryBefore: before,
        spawnProcess: fakeSpawn(async () => {
          spawned = true;
        }),
      }),
    ).rejects.toMatchObject({code: 'REMOVE_SHARED_TARGET_CONFLICT'});
    expect(spawned).toBe(false);
    expect(await readFile(join(canonical, 'SKILL.md'), 'utf8')).toContain('operation-skill');
  });

  it('blocks partial global removal before shared source provenance can be deleted', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await Promise.all([
      mkdir(join(homeDir, '.codex'), {recursive: true}),
      mkdir(join(homeDir, '.claude'), {recursive: true}),
      mkdir(join(projectRoot, '.git'), {recursive: true}),
    ]);
    await Promise.all([
      writeSkill(join(homeDir, '.agents/skills/operation-skill')),
      writeSkill(join(homeDir, '.claude/skills/operation-skill')),
    ]);
    const before = await buildInventory({cwd: projectRoot, homeDir});
    const plan = buildRemovePlan(
      {
        skillNames: ['operation-skill'],
        agentIds: ['claude-code'],
        scope: 'user',
        cwd: projectRoot,
      },
      runtime,
    );

    await expect(
      executeOperation(plan, {
        homeDir,
        inventoryBefore: before,
        spawnProcess: fakeSpawn(async () => undefined),
      }),
    ).rejects.toMatchObject({code: 'REMOVE_GLOBAL_PROVENANCE_CONFLICT'});
  });

  it('allows a project-only independent Agent target to be removed while canonical remains', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await Promise.all([
      mkdir(join(homeDir, '.codex'), {recursive: true}),
      mkdir(join(homeDir, '.claude'), {recursive: true}),
      mkdir(join(projectRoot, '.git'), {recursive: true}),
    ]);
    const canonical = join(projectRoot, '.agents/skills/operation-skill');
    const claudeTarget = join(projectRoot, '.claude/skills/operation-skill');
    await Promise.all([writeSkill(canonical), writeSkill(claudeTarget)]);
    const before = await buildInventory({cwd: projectRoot, homeDir});
    const plan = buildRemovePlan(
      {
        skillNames: ['operation-skill'],
        agentIds: ['claude-code'],
        scope: 'project',
        cwd: projectRoot,
      },
      runtime,
    );

    const result = await executeOperation(plan, {
      homeDir,
      inventoryBefore: before,
      spawnProcess: fakeSpawn(() => rm(claudeTarget, {recursive: true, force: true})),
    });

    expect(result.verification.status).toBe('verified');
    expect(await readFile(join(canonical, 'SKILL.md'), 'utf8')).toContain('operation-skill');
  });

  it('fails removal verification when any selected Agent target remains', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(homeDir, '.claude'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const codexTarget = join(projectRoot, '.agents/skills/operation-skill');
    const claudeTarget = join(projectRoot, '.claude/skills/operation-skill');
    await writeSkill(codexTarget);
    await writeSkill(claudeTarget);
    const plan = buildRemovePlan(
      {
        skillNames: ['operation-skill'],
        agentIds: ['codex', 'claude-code'],
        scope: 'project',
        cwd: projectRoot,
      },
      runtime,
    );

    const result = await executeOperation(plan, {
      homeDir,
      spawnProcess: fakeSpawn(() => rm(codexTarget, {recursive: true, force: true})),
    });

    expect(result.verification.status).toBe('failed');
    expect(result.verification.messages[0]).toContain(
      'operation-skill for claude-code (project)',
    );
  });

  it('fails removal verification when a duplicate selected copy remains', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const sharedTarget = join(projectRoot, '.agents/skills/operation-skill');
    const agentTarget = join(projectRoot, '.codex/skills/operation-skill');
    await writeSkill(sharedTarget);
    await writeSkill(agentTarget);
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
      spawnProcess: fakeSpawn(() => rm(sharedTarget, {recursive: true, force: true})),
    });

    expect(result.verification.status).toBe('failed');
    expect(result.verification.messages[0]).toContain('operation-skill for codex (project)');
  });

  it('does not treat an upstream no-op with exit code zero as success', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    await writeSkill(join(projectRoot, '.agents/skills/operation-skill'));
    const plan = buildUpdatePlan(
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
      spawnProcess: fakeSpawn(
        async () => undefined,
        'No installed skills found matching: operation-skill\n',
      ),
    });

    expect(result.execution.exitCode).toBe(0);
    expect(result.verification.status).toBe('failed');
    expect(result.verification.messages[0]).toMatch(/without changing anything/);
  });

  it('does not verify a silent remove that changed no snapshotted target', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const plan = buildRemovePlan(
      {
        skillNames: ['missing-skill'],
        agentIds: ['codex'],
        scope: 'project',
        cwd: projectRoot,
      },
      runtime,
    );

    const result = await executeOperation(plan, {
      homeDir,
      spawnProcess: fakeSpawn(async () => undefined, ''),
    });

    expect(result.execution.exitCode).toBe(0);
    expect(result.verification.status).toBe('failed');
    expect(result.verification.messages[0]).toContain(
      'without changing any snapshotted target',
    );
    expect(result.record.status).toBe('failed');
  });

  it('checks every explicit Skill target in a controlled update', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    await writeSkill(join(projectRoot, '.agents/skills/operation-skill'));
    const plan = buildUpdatePlan(
      {
        source: 'owner/repo',
        skillNames: ['operation-skill', 'second-skill'],
        agentIds: ['codex'],
        scope: 'project',
        mode: 'copy',
        cwd: projectRoot,
      },
      runtime,
    );

    expect(plan.agentIds).toEqual(['codex']);
    const result = await executeOperation(plan, {
      homeDir,
      spawnProcess: fakeSpawn(async () => undefined),
    });

    expect(result.verification.status).toBe('failed');
    expect(result.verification.messages[0]).toContain(
      'second-skill for codex (project)',
    );
  });
});
