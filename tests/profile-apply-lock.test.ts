import {EventEmitter} from 'node:events';
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';

import {afterEach, describe, expect, it} from 'vitest';

import type {
  SpawnedProcess,
  SpawnProcess,
} from '../src/adapters/skills-cli/executor.js';
import {buildInventory} from '../src/application/build-inventory.js';
import {
  applyProfilePlan,
  buildProfileApplyPlan,
} from '../src/application/profile-apply.js';
import {diffProfile} from '../src/application/profile-diff.js';
import {OperationError} from '../src/domain/operation-errors.js';
import type {SkillsProfile} from '../src/domain/profile.js';
import {writeLockDirectory} from '../src/platform/data-paths.js';

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, {recursive: true, force: true})));
});

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'skills-console-profile-apply-lock-'));
  temporaryPaths.push(path);
  return path;
}

async function writeSkill(path: string, name: string): Promise<void> {
  await mkdir(path, {recursive: true});
  await writeFile(
    join(path, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Profile apply lock fixture.\n---\n`,
  );
}

function fakeSpawn(actions: Array<() => Promise<void>>): SpawnProcess {
  let index = 0;
  return () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const emitter = new EventEmitter();
    const handle = emitter as unknown as SpawnedProcess;
    handle.stdout = stdout;
    handle.stderr = stderr;
    handle.kill = () => true;
    const action = actions[index++];
    queueMicrotask(() => {
      void (action?.() ?? Promise.reject(new Error('Unexpected Profile operation.')))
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

async function fixture() {
  const homeDir = await temporaryDirectory();
  const projectRoot = await temporaryDirectory();
  const dataRoot = join(homeDir, 'data');
  await mkdir(join(homeDir, '.codex'), {recursive: true});
  await mkdir(join(projectRoot, '.git'), {recursive: true});
  return {
    homeDir,
    projectRoot,
    dataRoot,
    inventory: await buildInventory({cwd: projectRoot, homeDir}),
  };
}

function profile(...skillNames: string[]): SkillsProfile {
  return {
    schemaVersion: 1,
    name: 'apply-lock',
    policy: {removeExtras: false, manageUserScope: false},
    skills: skillNames.map((name) => ({
      name,
      source: 'owner/repo',
      agentIds: ['codex'],
      scope: 'project',
      mode: 'copy',
    })),
  };
}

describe('Profile apply write lease', () => {
  it('uses one lease nonce across every executable child operation', async () => {
    const {inventory, projectRoot, dataRoot} = await fixture();
    const desired = profile('alpha-skill', 'beta-skill');
    const plan = buildProfileApplyPlan(diffProfile(desired, inventory), inventory);
    const nonces: string[] = [];
    const action = (skillName: string) => async () => {
      const owner = JSON.parse(
        await readFile(join(writeLockDirectory(dataRoot), 'owner.json'), 'utf8'),
      ) as {nonce: string; operationKind: string};
      nonces.push(owner.nonce);
      expect(owner.operationKind).toBe('profile-apply');
      await writeSkill(join(projectRoot, '.agents/skills', skillName), skillName);
    };

    const result = await applyProfilePlan(plan, inventory, {
      dataRoot,
      spawnProcess: fakeSpawn([action('alpha-skill'), action('beta-skill')]),
    });

    expect(result.operations).toHaveLength(2);
    expect(new Set(nonces).size).toBe(1);
    expect(
      result.operations.every(
        (operation) => operation.verification.status === 'indeterminate',
      ),
    ).toBe(true);
    await expect(stat(writeLockDirectory(dataRoot))).rejects.toThrow();
  });

  it('rejects a stale plan inside the lease before executing any child command', async () => {
    const {inventory, projectRoot, dataRoot} = await fixture();
    const desired = profile('beta-skill');
    const plan = buildProfileApplyPlan(diffProfile(desired, inventory), inventory);
    await writeSkill(
      join(projectRoot, '.agents/skills/unexpected-skill'),
      'unexpected-skill',
    );
    let spawned = false;

    try {
      await applyProfilePlan(plan, inventory, {
        dataRoot,
        spawnProcess: fakeSpawn([
          async () => {
            spawned = true;
          },
        ]),
      });
      throw new Error('Expected Profile stale-plan rejection.');
    } catch (caught) {
      expect(caught).toBeInstanceOf(OperationError);
      expect((caught as OperationError).code).toBe('PROFILE_PLAN_STALE');
    }

    expect(spawned).toBe(false);
    await expect(stat(join(projectRoot, '.agents/skills/beta-skill'))).rejects.toThrow();
    await expect(stat(writeLockDirectory(dataRoot))).rejects.toThrow();
  });
});
