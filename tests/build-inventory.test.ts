import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, describe, expect, it} from 'vitest';

import {buildInventory} from '../src/application/build-inventory.js';

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, {recursive: true, force: true})));
});

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'skills-console-inventory-'));
  temporaryPaths.push(path);
  return path;
}

async function writeSkill(path: string, description: string): Promise<void> {
  await mkdir(path, {recursive: true});
  await writeFile(
    join(path, 'SKILL.md'),
    `---\nname: shared-skill\ndescription: ${description}\n---\n`,
  );
}

describe('buildInventory', () => {
  it('marks a project skill as effective over a user skill', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    await writeSkill(join(homeDir, '.codex/skills/shared-skill'), 'User copy.');
    await writeSkill(join(projectRoot, '.agents/skills/shared-skill'), 'Project copy.');

    const inventory = await buildInventory({cwd: projectRoot, homeDir});
    const group = inventory.skills.find((item) => item.name === 'shared-skill');

    expect(group?.installations).toHaveLength(2);
    expect(group?.installations.find((item) => item.scope === 'project')?.isEffective).toBe(true);
    expect(group?.installations.find((item) => item.scope === 'user')?.isEffective).toBe(false);
    expect(inventory.diagnostics.some((item) => item.code === 'project-shadows-user')).toBe(true);
  });
});
