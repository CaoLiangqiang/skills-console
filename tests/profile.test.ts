import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, describe, expect, it} from 'vitest';

import {buildInventory} from '../src/application/build-inventory.js';
import {buildProfileApplyPlan} from '../src/application/profile-apply.js';
import {diffProfile} from '../src/application/profile-diff.js';
import {
  exportInventoryProfile,
  loadProfile,
  saveProfile,
} from '../src/application/profile-store.js';
import type {SkillsProfile} from '../src/domain/profile.js';

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, {recursive: true, force: true})));
});

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'skills-console-profile-'));
  temporaryPaths.push(path);
  return path;
}

async function fixtureInventory() {
  const homeDir = await temporaryDirectory();
  const projectRoot = await temporaryDirectory();
  await mkdir(join(homeDir, '.codex'), {recursive: true});
  await mkdir(join(projectRoot, '.git'), {recursive: true});
  const skillPath = join(projectRoot, '.agents/skills/alpha-skill');
  await mkdir(skillPath, {recursive: true});
  await writeFile(
    join(skillPath, 'SKILL.md'),
    `---\nname: alpha-skill\ndescription: Profile test fixture.\n---\n`,
  );
  await writeFile(
    join(projectRoot, 'skills-lock.json'),
    JSON.stringify({
      version: 1,
      skills: {
        'alpha-skill': {
          source: 'owner/repo',
          sourceUrl: 'https://github.com/owner/repo.git',
        },
      },
    }),
  );
  return {inventory: await buildInventory({cwd: projectRoot, homeDir}), projectRoot};
}

describe('Skills profiles', () => {
  it('exports, saves, and reloads project desired state', async () => {
    const {inventory, projectRoot} = await fixtureInventory();
    const profile = exportInventoryProfile(inventory);
    const path = join(projectRoot, 'skills-profile.json');

    await saveProfile(path, profile);
    const loaded = await loadProfile(path);

    expect(loaded.name).toBe(profile.name);
    expect(loaded.skills).toEqual([
      {
        name: 'alpha-skill',
        source: 'https://github.com/owner/repo.git',
        agentIds: ['codex'],
        scope: 'project',
        mode: 'copy',
      },
    ]);
  });

  it('normalizes source formats and reports missing desired Skills', async () => {
    const {inventory} = await fixtureInventory();
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'test',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [
        {
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['codex'],
          scope: 'project',
          mode: 'copy',
        },
        {
          name: 'beta-skill',
          source: 'owner/repo',
          agentIds: ['codex'],
          scope: 'project',
          mode: 'symlink',
        },
      ],
    };

    const diff = diffProfile(profile, inventory);

    expect(diff.entries.find((entry) => entry.skillName === 'alpha-skill')?.status).toBe('satisfied');
    expect(diff.entries.find((entry) => entry.skillName === 'beta-skill')?.status).toBe('missing');
    expect(diff.summary.missing).toBe(1);
  });

  it('builds installs and opt-in removals from profile differences', async () => {
    const {inventory} = await fixtureInventory();
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'replace',
      policy: {removeExtras: true, manageUserScope: false},
      skills: [
        {
          name: 'beta-skill',
          source: 'owner/repo',
          agentIds: ['codex'],
          scope: 'project',
          mode: 'symlink',
        },
      ],
    };

    const plan = buildProfileApplyPlan(diffProfile(profile, inventory), inventory);

    expect(plan.map((item) => item.action).sort()).toEqual(['install', 'remove']);
    expect(plan.find((item) => item.action === 'install')?.command?.displayCommand).toContain('beta-skill');
    expect(plan.find((item) => item.action === 'remove')?.command?.displayCommand).toContain('alpha-skill');
  });
});
