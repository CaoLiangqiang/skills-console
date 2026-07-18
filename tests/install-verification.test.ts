import {mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, describe, expect, it} from 'vitest';

import {buildInstallPlan} from '../src/adapters/skills-cli/command-builder.js';
import type {SkillsCliRuntime} from '../src/adapters/skills-cli/types.js';
import {buildInventory} from '../src/application/build-inventory.js';
import {verifyOperation} from '../src/application/skill-operations.js';
import type {Scope} from '../src/domain/types.js';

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

async function fixture(): Promise<{
  homeDir: string;
  projectRoot: string;
  runtimeEnvironment: NodeJS.ProcessEnv;
}> {
  const homeDir = await mkdtemp(join(tmpdir(), 'skills-console-install-verification-home-'));
  const projectRoot = await mkdtemp(join(tmpdir(), 'skills-console-install-verification-project-'));
  temporaryPaths.push(homeDir, projectRoot);
  await Promise.all([
    mkdir(join(homeDir, '.codex'), {recursive: true}),
    mkdir(join(homeDir, '.claude'), {recursive: true}),
    mkdir(join(projectRoot, '.git'), {recursive: true}),
  ]);
  return {
    homeDir,
    projectRoot,
    runtimeEnvironment: {
      HOME: homeDir,
      XDG_STATE_HOME: join(homeDir, '.local/state'),
    },
  };
}

async function writeSkill(path: string, skillName = 'alpha-skill'): Promise<void> {
  await mkdir(path, {recursive: true});
  await writeFile(
    join(path, 'SKILL.md'),
    `---\nname: ${skillName}\ndescription: Install verification fixture.\n---\n`,
  );
}

async function writeLock(
  fixtureValue: Awaited<ReturnType<typeof fixture>>,
  scope: Scope,
  source: string,
  skillName = 'alpha-skill',
): Promise<void> {
  const path =
    scope === 'project'
      ? join(fixtureValue.projectRoot, 'skills-lock.json')
      : join(fixtureValue.runtimeEnvironment.XDG_STATE_HOME!, 'skills/.skill-lock.json');
  await mkdir(join(path, '..'), {recursive: true});
  await writeFile(
    path,
    JSON.stringify({version: 3, skills: {[skillName]: {source}}}),
  );
}

function installPlan(
  projectRoot: string,
  input: {
    source: string;
    agentIds: string[];
    scope: Scope;
    mode: 'copy' | 'symlink';
  },
) {
  return buildInstallPlan(
    {
      ...input,
      skillNames: ['alpha-skill'],
      cwd: projectRoot,
    },
    runtime,
  );
}

async function inventoryFor(value: Awaited<ReturnType<typeof fixture>>) {
  return buildInventory({
    cwd: value.projectRoot,
    homeDir: value.homeDir,
    runtimeEnvironment: value.runtimeEnvironment,
  });
}

describe('install verification', () => {
  it('validates copy topology and source metadata without claiming content provenance', async () => {
    const value = await fixture();
    await writeSkill(join(value.projectRoot, '.agents/skills/alpha-skill'));
    await writeLock(value, 'project', 'https://github.com/Owner/Repo.git');
    const plan = installPlan(value.projectRoot, {
      source: 'Owner/Repo@main',
      agentIds: ['codex'],
      scope: 'project',
      mode: 'copy',
    });

    const verification = await verifyOperation(
      plan,
      await inventoryFor(value),
      value.runtimeEnvironment,
    );

    expect(verification.status).toBe('verified');
    expect(verification.messages[0]).toContain('copy mode');
    expect(verification.messages[0]).toContain('content revision/hash was not verified');
  });

  it('normalizes an upstream single-Agent symlink request to effective copy mode', async () => {
    const value = await fixture();
    await writeSkill(join(value.projectRoot, '.agents/skills/alpha-skill'));
    await writeLock(value, 'project', 'owner/repo');
    const plan = installPlan(value.projectRoot, {
      source: 'owner/repo',
      agentIds: ['codex'],
      scope: 'project',
      mode: 'symlink',
    });

    const verification = await verifyOperation(
      plan,
      await inventoryFor(value),
      value.runtimeEnvironment,
    );

    expect(verification.status).toBe('verified');
    expect(verification.messages[0]).toContain('copy (normalized from requested symlink)');
  });

  it('preserves POSIX local path case while resolving relative sources', async () => {
    const value = await fixture();
    const localSource = join(value.projectRoot, 'SourceCase');
    await mkdir(localSource, {recursive: true});
    await writeSkill(join(value.projectRoot, '.agents/skills/alpha-skill'));
    await writeLock(value, 'project', localSource);
    const plan = installPlan(value.projectRoot, {
      source: 'SourceCase',
      agentIds: ['codex'],
      scope: 'project',
      mode: 'copy',
    });
    const inventory = await inventoryFor(value);

    expect(
      (await verifyOperation(plan, inventory, value.runtimeEnvironment)).status,
    ).toBe('verified');

    await writeLock(value, 'project', join(value.projectRoot, 'sourcecase'));
    const mismatch = await verifyOperation(plan, inventory, value.runtimeEnvironment);
    expect(mismatch.status).toBe('failed');
    expect(mismatch.messages[0]).toContain('Source mismatch');
  });

  it('rejects a symbolic link when effective copy mode was required', async () => {
    const value = await fixture();
    const physical = join(value.projectRoot, 'physical/alpha-skill');
    const target = join(value.projectRoot, '.agents/skills/alpha-skill');
    await writeSkill(physical);
    await mkdir(join(target, '..'), {recursive: true});
    await symlink(physical, target, 'dir');
    await writeLock(value, 'project', 'owner/repo');
    const plan = installPlan(value.projectRoot, {
      source: 'owner/repo',
      agentIds: ['codex'],
      scope: 'project',
      mode: 'copy',
    });

    const verification = await verifyOperation(
      plan,
      await inventoryFor(value),
      value.runtimeEnvironment,
    );

    expect(verification.status).toBe('failed');
    expect(verification.messages[0]).toContain('expected copy mode');
  });

  it('verifies mixed-Agent canonical content and Agent-facing symlink topology', async () => {
    const value = await fixture();
    const canonical = join(value.projectRoot, '.agents/skills/alpha-skill');
    const agentTarget = join(value.projectRoot, '.claude/skills/alpha-skill');
    await writeSkill(canonical);
    await mkdir(join(agentTarget, '..'), {recursive: true});
    await symlink(canonical, agentTarget, 'dir');
    await writeLock(value, 'project', 'owner/repo');
    const plan = installPlan(value.projectRoot, {
      source: 'owner/repo',
      agentIds: ['codex', 'claude-code'],
      scope: 'project',
      mode: 'symlink',
    });

    const verification = await verifyOperation(
      plan,
      await inventoryFor(value),
      value.runtimeEnvironment,
    );

    expect(verification.status).toBe('verified');
    expect(verification.messages[0]).toContain('symlink mode');
  });

  it('rejects symlink fallback-to-copy topology for mixed Agents', async () => {
    const value = await fixture();
    await Promise.all([
      writeSkill(join(value.projectRoot, '.agents/skills/alpha-skill')),
      writeSkill(join(value.projectRoot, '.claude/skills/alpha-skill')),
    ]);
    await writeLock(value, 'project', 'owner/repo');
    const plan = installPlan(value.projectRoot, {
      source: 'owner/repo',
      agentIds: ['codex', 'claude-code'],
      scope: 'project',
      mode: 'symlink',
    });

    const verification = await verifyOperation(
      plan,
      await inventoryFor(value),
      value.runtimeEnvironment,
    );

    expect(verification.status).toBe('failed');
    expect(verification.messages[0]).toContain('Agent-facing symbolic link');
  });

  it('rejects a user installation shadowed for the selected Agent by project scope', async () => {
    const value = await fixture();
    await Promise.all([
      writeSkill(join(value.homeDir, '.agents/skills/alpha-skill')),
      writeSkill(join(value.projectRoot, '.agents/skills/alpha-skill')),
    ]);
    await writeLock(value, 'user', 'owner/repo');
    const plan = installPlan(value.projectRoot, {
      source: 'owner/repo',
      agentIds: ['codex'],
      scope: 'user',
      mode: 'copy',
    });

    const verification = await verifyOperation(
      plan,
      await inventoryFor(value),
      value.runtimeEnvironment,
    );

    expect(verification.status).toBe('failed');
    expect(verification.messages[0]).toContain('not effective');
    expect(verification.messages[0]).toContain('shadowed');
  });

  it('uses the child XDG state root as user-scope source evidence', async () => {
    const value = await fixture();
    await writeSkill(join(value.homeDir, '.agents/skills/alpha-skill'));
    await writeLock(value, 'user', 'https://github.com/Owner/Repo.git');
    const plan = installPlan(value.projectRoot, {
      source: 'owner/repo',
      agentIds: ['codex'],
      scope: 'user',
      mode: 'copy',
    });

    const verification = await verifyOperation(
      plan,
      await inventoryFor(value),
      value.runtimeEnvironment,
    );

    expect(verification.status).toBe('verified');
  });
});
