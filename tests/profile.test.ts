import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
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
  return {
    inventory: await buildInventory({cwd: projectRoot, homeDir}),
    projectRoot,
    homeDir,
  };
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

  it('exports only credential-free replayable sources', async () => {
    const {inventory} = await fixtureInventory();
    inventory.installations[0]!.source =
      'https://user:super-secret@example.com/owner/repo.git?ref=main&token=top-secret';

    const profile = exportInventoryProfile(inventory);
    const serialized = JSON.stringify(profile);

    expect(profile.skills[0]?.source).toBe(
      'https://example.com/owner/repo.git?ref=main',
    );
    expect(serialized).not.toContain('super-secret');
    expect(serialized).not.toContain('top-secret');
    expect(serialized).not.toContain('***');
  });

  it('normalizes Profile sources before saving them to disk', async () => {
    const projectRoot = await temporaryDirectory();
    const path = join(projectRoot, 'skills-profile.json');
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'credential-free-profile',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [{
        name: 'alpha-skill',
        source:
          'https://user:super-secret@example.com/owner/repo.git?ref=main&opaque=mystery-secret',
        agentIds: ['codex'],
        scope: 'project',
        mode: 'copy',
      }],
    };

    await saveProfile(path, profile);
    const serialized = await readFile(path, 'utf8');
    const loaded = await loadProfile(path);

    expect(loaded.skills[0]?.source).toBe(
      'https://example.com/owner/repo.git?ref=main',
    );
    expect(serialized).not.toContain('super-secret');
    expect(serialized).not.toContain('mystery-secret');
    expect(serialized).not.toContain('***');

    profile.skills[0]!.source = '***';
    await expect(saveProfile(path, profile)).rejects.toThrow(/non-replayable source/);
  });

  it('rejects Agent IDs outside the stable registry', async () => {
    const projectRoot = await temporaryDirectory();
    const path = join(projectRoot, 'skills-profile.json');
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        name: 'unsupported-agent',
        skills: [{
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['future-agent'],
          scope: 'project',
          mode: 'copy',
        }],
      }),
    );

    await expect(loadProfile(path)).rejects.toThrow(/Invalid agentIds/);
  });

  it('rejects duplicate Agent cells inside one declaration', async () => {
    const projectRoot = await temporaryDirectory();
    const path = join(projectRoot, 'skills-profile.json');
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        name: 'duplicate-agent-cell',
        skills: [{
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['codex', 'codex'],
          scope: 'project',
          mode: 'copy',
        }],
      }),
    );

    await expect(loadProfile(path)).rejects.toThrow(/Duplicate agentIds/);
  });

  it.each([
    {
      name: 'duplicate',
      second: {source: 'owner/repo', mode: 'copy'},
    },
    {
      name: 'conflicting',
      second: {source: 'other/repo', mode: 'symlink'},
    },
  ])('rejects $name declarations for the same Skill, scope, and Agent', async ({second}) => {
    const projectRoot = await temporaryDirectory();
    const path = join(projectRoot, 'skills-profile.json');
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        name: 'duplicate-cell',
        skills: [
          {
            name: 'alpha-skill',
            source: 'owner/repo',
            agentIds: ['codex'],
            scope: 'project',
            mode: 'copy',
          },
          {
            name: 'alpha-skill',
            agentIds: ['codex'],
            scope: 'project',
            ...second,
          },
        ],
      }),
    );

    await expect(loadProfile(path)).rejects.toThrow(
      /Duplicate or conflicting declaration/,
    );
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

  it('blocks on unobservable symlink mode for a single logical target', async () => {
    const {inventory} = await fixtureInventory();
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'mode',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [
        {
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['codex'],
          scope: 'project',
          mode: 'symlink',
        },
      ],
    };

    const diff = diffProfile(profile, inventory);

    expect(diff.entries[0]?.status).toBe('mode-unknown');
    expect(diff.summary.modeUnknown).toBe(1);
    expect(diff.hasDrift).toBe(true);
    expect(diff.hasActionableChanges).toBe(false);
    expect(diff.hasBlockedChanges).toBe(true);
    expect(diff.hasChanges).toBe(false);
  });

  it('accepts canonical directory plus Agent symlink topology', async () => {
    const {inventory, projectRoot} = await fixtureInventory();
    const canonical = inventory.installations.find(
      (installation) => installation.skillName === 'alpha-skill',
    )!;
    inventory.installations.push({
      ...canonical,
      id: 'claude-alpha-symlink',
      path: join(projectRoot, '.claude/skills/alpha-skill'),
      agentIds: ['claude-code'],
      linkKind: 'symlink',
    });
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'canonical-symlink-topology',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [
        {
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['codex', 'claude-code'],
          scope: 'project',
          mode: 'symlink',
        },
      ],
    };

    const exported = exportInventoryProfile(inventory);
    const diff = diffProfile(profile, inventory);

    expect(exported.skills).toEqual([
      {
        name: 'alpha-skill',
        source: 'https://github.com/owner/repo.git',
        agentIds: ['claude-code', 'codex'],
        scope: 'project',
        mode: 'symlink',
      },
    ]);
    expect(diff.entries[0]?.status).toBe('satisfied');
    expect(diff.hasDrift).toBe(false);
  });

  it('checks source metadata independently for every target Agent', async () => {
    const {inventory, projectRoot} = await fixtureInventory();
    const codexInstallation = inventory.installations.find(
      (installation) => installation.skillName === 'alpha-skill',
    )!;
    inventory.installations.push({
      ...codexInstallation,
      id: 'claude-alpha',
      path: join(projectRoot, '.claude/skills/alpha-skill'),
      realPath: join(projectRoot, '.claude/skills/alpha-skill'),
      agentIds: ['claude-code'],
      source: 'different/repo',
    });
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'per-agent-source',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [
        {
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['codex', 'claude-code'],
          scope: 'project',
          mode: 'copy',
        },
      ],
    };

    const diff = diffProfile(profile, inventory);

    expect(diff.entries[0]?.status).toBe('source-mismatch');
    expect(diff.entries[0]?.message).toContain('claude-code');
  });

  it('reports source-unknown for the specific target Agent without source metadata', async () => {
    const {inventory, projectRoot} = await fixtureInventory();
    const codexInstallation = inventory.installations.find(
      (installation) => installation.skillName === 'alpha-skill',
    )!;
    inventory.installations.push({
      ...codexInstallation,
      id: 'claude-alpha-unknown',
      path: join(projectRoot, '.claude/skills/alpha-skill'),
      realPath: join(projectRoot, '.claude/skills/alpha-skill'),
      agentIds: ['claude-code'],
      source: undefined,
    });
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'per-agent-source-unknown',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [
        {
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['codex', 'claude-code'],
          scope: 'project',
          mode: 'copy',
        },
      ],
    };

    const diff = diffProfile(profile, inventory);
    const plan = buildProfileApplyPlan(diff, inventory);

    expect(diff.entries[0]?.status).toBe('source-unknown');
    expect(diff.entries[0]?.message).toContain('claude-code');
    expect(diff.hasDrift).toBe(true);
    expect(diff.hasActionableChanges).toBe(false);
    expect(diff.hasBlockedChanges).toBe(true);
    expect(plan).toEqual([
      expect.objectContaining({
        action: 'skip',
        reason: 'Source is unknown; refusing to overwrite.',
      }),
    ]);
  });

  it('does not accept conflicting effective duplicate sources for one Agent', async () => {
    const {inventory} = await fixtureInventory();
    const installation = inventory.installations.find(
      (item) => item.skillName === 'alpha-skill',
    )!;
    inventory.installations.push({
      ...installation,
      id: 'codex-alpha-conflict',
      path: `${installation.path}-conflict`,
      realPath: `${installation.realPath}-conflict`,
      source: 'different/repo',
    });
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'duplicate-source-conflict',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [
        {
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['codex'],
          scope: 'project',
          mode: 'copy',
        },
      ],
    };

    const diff = diffProfile(profile, inventory);

    expect(diff.entries[0]?.status).toBe('source-mismatch');
  });

  it('treats any untraceable duplicate as source-unknown before overwriting', async () => {
    const {inventory} = await fixtureInventory();
    const installation = inventory.installations.find(
      (item) => item.skillName === 'alpha-skill',
    )!;
    inventory.installations.push({
      ...installation,
      id: 'codex-alpha-unknown-duplicate',
      path: `${installation.path}-unknown`,
      realPath: `${installation.realPath}-unknown`,
      source: undefined,
    });
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'duplicate-source-unknown',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [
        {
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['codex'],
          scope: 'project',
          mode: 'copy',
        },
      ],
    };

    const diff = diffProfile(profile, inventory);
    const plan = buildProfileApplyPlan(diff, inventory);

    expect(diff.entries[0]?.status).toBe('source-unknown');
    expect(plan[0]?.action).toBe('skip');
  });

  it('does not accept conflicting duplicate modes for one Agent', async () => {
    const {inventory} = await fixtureInventory();
    const installation = inventory.installations.find(
      (item) => item.skillName === 'alpha-skill',
    )!;
    inventory.installations.push({
      ...installation,
      id: 'codex-alpha-mode-conflict',
      path: `${installation.path}-symlink`,
      realPath: `${installation.realPath}-symlink`,
      linkKind: 'symlink',
    });
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'duplicate-mode-conflict',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [
        {
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['codex'],
          scope: 'project',
          mode: 'copy',
        },
      ],
    };

    const diff = diffProfile(profile, inventory);

    expect(diff.entries[0]?.status).toBe('mode-mismatch');
  });

  it('builds a convergent apply plan when one Agent is missing and another has drift', async () => {
    const {inventory} = await fixtureInventory();
    const installation = inventory.installations.find(
      (item) => item.skillName === 'alpha-skill',
    )!;
    installation.source = 'different/repo';
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'mixed-missing-and-source-drift',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [
        {
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['codex', 'claude-code'],
          scope: 'project',
          mode: 'copy',
        },
      ],
    };

    const diff = diffProfile(profile, inventory);
    const plan = buildProfileApplyPlan(diff, inventory);

    expect(diff.entries[0]?.status).toBe('missing');
    expect(plan[0]?.command?.agentIds).toEqual(['codex', 'claude-code']);
  });

  it('does not overwrite an unknown-source Agent while installing a missing Agent', async () => {
    const {inventory} = await fixtureInventory();
    const installation = inventory.installations.find(
      (item) => item.skillName === 'alpha-skill',
    )!;
    installation.source = undefined;
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'mixed-missing-and-unknown-source',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [
        {
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['codex', 'claude-code'],
          scope: 'project',
          mode: 'copy',
        },
      ],
    };

    const diff = diffProfile(profile, inventory);
    const plan = buildProfileApplyPlan(diff, inventory);

    expect(diff.entries[0]?.status).toBe('missing');
    expect(diff.entries[0]?.actionableAgentIds).toEqual(['claude-code']);
    expect(diff.entries[0]?.blockedAgentIds).toEqual(['codex']);
    expect(diff.hasActionableChanges).toBe(true);
    expect(diff.hasBlockedChanges).toBe(true);
    expect(plan[0]?.command?.agentIds).toEqual(['claude-code']);
  });

  it('lets a shared canonical target satisfy a different universal Agent cell', async () => {
    const {inventory} = await fixtureInventory();
    expect(inventory.installations[0]?.agentIds).toEqual(['codex']);
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'gemini-shared-cell',
      policy: {removeExtras: true, manageUserScope: false},
      skills: [
        {
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['gemini-cli'],
          scope: 'project',
          mode: 'copy',
        },
      ],
    };

    const diff = diffProfile(profile, inventory);
    const plan = buildProfileApplyPlan(diff, inventory);

    expect(diff.entries).toEqual([
      expect.objectContaining({
        status: 'satisfied',
        missingAgentIds: [],
      }),
    ]);
    expect(diff.summary.extra).toBe(0);
    expect(diff.hasDrift).toBe(false);
    expect(plan).toEqual([]);
  });

  it('blocks an unknown-source shared cell without removing or overwriting it', async () => {
    const {inventory} = await fixtureInventory();
    inventory.installations[0]!.source = undefined;
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'gemini-shared-cell-unknown',
      policy: {removeExtras: true, manageUserScope: false},
      skills: [
        {
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['gemini-cli'],
          scope: 'project',
          mode: 'copy',
        },
      ],
    };

    const diff = diffProfile(profile, inventory);
    const plan = buildProfileApplyPlan(diff, inventory);

    expect(diff.entries).toEqual([
      expect.objectContaining({
        status: 'source-unknown',
        sourceUnknownAgentIds: ['gemini-cli'],
        actionableAgentIds: [],
        blockedAgentIds: ['gemini-cli'],
      }),
    ]);
    expect(diff.summary.extra).toBe(0);
    expect(plan).toEqual([
      expect.objectContaining({
        action: 'skip',
        reason: 'Source is unknown; refusing to overwrite.',
      }),
    ]);
  });

  it('blocks a canonical write that overlaps a blocked Agent symlink realPath', async () => {
    const {inventory, projectRoot} = await fixtureInventory();
    const canonical = inventory.installations.find(
      (item) => item.skillName === 'alpha-skill',
    )!;
    inventory.installations.push({
      ...canonical,
      id: 'blocked-claude-symlink',
      path: join(projectRoot, '.claude/skills/alpha-skill'),
      agentIds: ['claude-code'],
      linkKind: 'symlink',
      source: undefined,
    });
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'blocked-symlink-realpath',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [
        {
          name: 'alpha-skill',
          source: 'owner/repo',
          agentIds: ['claude-code', 'gemini-cli'],
          scope: 'project',
          mode: 'copy',
        },
      ],
    };

    const diff = diffProfile(profile, inventory);
    const aliasRoot = await temporaryDirectory();
    const projectAlias = join(aliasRoot, 'project-alias');
    await symlink(projectRoot, projectAlias, 'dir');
    inventory.environment.projectRoot = projectAlias;
    inventory.environment.cwd = projectAlias;
    const plan = buildProfileApplyPlan(diff, inventory);
    const expectedEntry = diff.entries.find((entry) => entry.expected);

    expect(expectedEntry?.actionableAgentIds).toEqual(['gemini-cli']);
    expect(expectedEntry?.blockedAgentIds).toEqual(['claude-code']);
    expect(plan.filter((item) => item.command)).toHaveLength(0);
    expect(plan).toEqual([
      expect.objectContaining({
        action: 'skip',
        reason:
          'Physical install footprint overlaps a blocked Agent target; refusing to overwrite.',
      }),
    ]);
  });

  it('detects project extras when removeExtras is enabled with no declarations', async () => {
    const {inventory} = await fixtureInventory();
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'empty',
      policy: {removeExtras: true, manageUserScope: false},
      skills: [],
    };

    const diff = diffProfile(profile, inventory);
    const plan = buildProfileApplyPlan(diff, inventory);

    expect(diff.entries).toHaveLength(1);
    expect(diff.entries[0]?.status).toBe('extra');
    expect(diff.summary.extra).toBe(1);
    expect(diff.hasChanges).toBe(true);
    expect(plan).toHaveLength(1);
    expect(plan[0]?.action).toBe('remove');
  });

  it('detects both project and user extras for an empty strict managed profile', async () => {
    const {homeDir, projectRoot} = await fixtureInventory();
    const userSkillPath = join(homeDir, '.codex/skills/alpha-skill');
    await mkdir(userSkillPath, {recursive: true});
    await writeFile(
      join(userSkillPath, 'SKILL.md'),
      `---\nname: alpha-skill\ndescription: Shadowed user fixture.\n---\n`,
    );
    const inventory = await buildInventory({cwd: projectRoot, homeDir});
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'empty-all-scopes',
      policy: {removeExtras: true, manageUserScope: true},
      skills: [],
    };

    const diff = diffProfile(profile, inventory);

    expect(
      inventory.installations.find((installation) => installation.scope === 'user')?.isEffective,
    ).toBe(false);
    expect(diff.entries.map((entry) => entry.scope).sort()).toEqual(['project', 'user']);
    expect(diff.summary.extra).toBe(2);
  });

  it('reports managed-scope extras without making them actionable when removal is disabled', async () => {
    const {homeDir, projectRoot} = await fixtureInventory();
    const userSkillPath = join(homeDir, '.codex/skills/user-only-skill');
    await mkdir(userSkillPath, {recursive: true});
    await writeFile(
      join(userSkillPath, 'SKILL.md'),
      `---\nname: user-only-skill\ndescription: User-only fixture.\n---\n`,
    );
    const inventory = await buildInventory({cwd: projectRoot, homeDir});
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'observe-all-scopes',
      policy: {removeExtras: false, manageUserScope: true},
      skills: [],
    };

    const diff = diffProfile(profile, inventory);
    const plan = buildProfileApplyPlan(diff, inventory);

    expect(diff.entries.map((entry) => entry.scope).sort()).toEqual(['project', 'user']);
    expect(diff.hasChanges).toBe(false);
    expect(plan).toEqual([]);
  });

  it('ignores user-scope extras when user management is disabled', async () => {
    const {homeDir, projectRoot} = await fixtureInventory();
    const userSkillPath = join(homeDir, '.codex/skills/user-only-skill');
    await mkdir(userSkillPath, {recursive: true});
    await writeFile(
      join(userSkillPath, 'SKILL.md'),
      `---\nname: user-only-skill\ndescription: User-only fixture.\n---\n`,
    );
    const inventory = await buildInventory({cwd: projectRoot, homeDir});
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'project-only',
      policy: {removeExtras: true, manageUserScope: false},
      skills: [],
    };

    const diff = diffProfile(profile, inventory);

    expect(diff.entries).toHaveLength(1);
    expect(diff.entries[0]?.scope).toBe('project');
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
