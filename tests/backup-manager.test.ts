import {mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, describe, expect, it} from 'vitest';

import {buildRemovePlan} from '../src/adapters/skills-cli/command-builder.js';
import type {SkillsCliRuntime} from '../src/adapters/skills-cli/types.js';
import {
  createOperationSnapshot,
  restoreOperationSnapshot,
} from '../src/application/backup-manager.js';
import {buildInventory} from '../src/application/build-inventory.js';
import type {OperationSnapshot} from '../src/domain/operations.js';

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

async function writeSkill(path: string): Promise<void> {
  await mkdir(path, {recursive: true});
  await writeFile(
    join(path, 'SKILL.md'),
    `---\nname: linked-skill\ndescription: Linked backup fixture.\n---\n`,
  );
}

describe('backup manager', () => {
  it('restores a missing symlink target as a safe local directory fallback', async () => {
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
    const snapshot = await createOperationSnapshot(plan, inventory, dataRoot);
    await rm(link, {force: true});
    await rm(source, {recursive: true, force: true});

    const result = await restoreOperationSnapshot(snapshot);

    expect((await stat(link)).isDirectory()).toBe(true);
    expect(await readFile(join(link, 'SKILL.md'), 'utf8')).toContain('linked-skill');
    expect(result.fallbacks).toHaveLength(1);
  });

  it('refuses to remove a created path outside recorded roots', async () => {
    const root = await temporaryDirectory();
    const outside = await temporaryDirectory();
    const protectedFile = join(outside, 'keep.txt');
    await writeFile(protectedFile, 'keep');
    const snapshot: OperationSnapshot = {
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
});
