import {lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

import {afterEach, describe, expect, it} from 'vitest';

import {
  buildInstallPlan,
  buildRemovePlan,
  buildUpdatePlan,
  bundledSkillsRuntime,
} from '../src/adapters/skills-cli/command-builder.js';
import {
  resolveInstallMutationFootprint,
  resolveRemovalTargetPaths,
} from '../src/adapters/skills-cli/target-resolver.js';
import {buildInventory} from '../src/application/build-inventory.js';
import {
  applyProfilePlan,
  buildProfileApplyPlan,
} from '../src/application/profile-apply.js';
import {diffProfile} from '../src/application/profile-diff.js';
import {exportInventoryProfile} from '../src/application/profile-store.js';
import {executeOperation} from '../src/application/skill-operations.js';
import type {SkillsProfile} from '../src/domain/profile.js';

const temporaryPaths: string[] = [];
const fixtureSource = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/skill-source');

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, {recursive: true, force: true})));
});

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'skills-console-contract-'));
  temporaryPaths.push(path);
  return path;
}

describe('skills CLI contract', () => {
  it('installs a local fixture with the bundled upstream CLI and verifies the resulting inventory', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const dataRoot = join(homeDir, 'skills-console-data');
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const runtime = bundledSkillsRuntime();
    runtime.environment = {
      ...runtime.environment,
      HOME: homeDir,
      XDG_CONFIG_HOME: join(homeDir, '.config'),
      XDG_DATA_HOME: join(homeDir, '.local/share'),
      XDG_STATE_HOME: join(homeDir, '.local/state'),
    };
    const plan = buildInstallPlan(
      {
        source: fixtureSource,
        skillNames: ['alpha-skill'],
        agentIds: ['codex'],
        scope: 'project',
        mode: 'copy',
        cwd: projectRoot,
      },
      runtime,
    );

    const result = await executeOperation(plan, {homeDir, dataRoot});
    const installation = result.inventory.installations.find(
      (item) => item.skillName === 'alpha-skill' && item.scope === 'project',
    );

    expect(result.execution.exitCode).toBe(0);
    expect(result.verification.status).toBe('verified');
    expect(result.verification.messages[0]).toContain('copy mode');
    expect(result.verification.messages[0]).toContain('content revision/hash was not verified');
    expect(installation).toMatchObject({
      agentIds: ['codex'],
      linkKind: 'directory',
      mutable: true,
      source: fixtureSource,
    });
  });

  it('verifies the bundled CLI mixed-Agent symlink topology and local source identity', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const dataRoot = join(homeDir, 'skills-console-data');
    await Promise.all([
      mkdir(join(homeDir, '.codex'), {recursive: true}),
      mkdir(join(homeDir, '.claude'), {recursive: true}),
      mkdir(join(projectRoot, '.git'), {recursive: true}),
    ]);
    const runtime = bundledSkillsRuntime();
    runtime.environment = {
      ...runtime.environment,
      HOME: homeDir,
      XDG_CONFIG_HOME: join(homeDir, '.config'),
      XDG_DATA_HOME: join(homeDir, '.local/share'),
      XDG_STATE_HOME: join(homeDir, '.local/state'),
    };
    const plan = buildInstallPlan(
      {
        source: fixtureSource,
        skillNames: ['alpha-skill'],
        agentIds: ['codex', 'claude-code'],
        scope: 'project',
        mode: 'symlink',
        cwd: projectRoot,
      },
      runtime,
    );

    const result = await executeOperation(plan, {homeDir, dataRoot});
    const canonical = join(projectRoot, '.agents/skills/alpha-skill');
    const claudeTarget = join(projectRoot, '.claude/skills/alpha-skill');

    expect(result.execution.exitCode).toBe(0);
    expect(result.verification.status).toBe('verified');
    expect(result.verification.messages[0]).toContain('symlink mode');
    expect(result.verification.messages[0]).toContain('content revision/hash was not verified');
    expect((await lstat(canonical)).isDirectory()).toBe(true);
    expect((await lstat(claudeTarget)).isSymbolicLink()).toBe(true);
    expect(await realpath(claudeTarget)).toBe(await realpath(canonical));

    const exported = exportInventoryProfile(result.inventory);
    expect(exported.skills).toEqual([
      {
        name: 'alpha-skill',
        source: fixtureSource,
        agentIds: ['claude-code', 'codex'],
        scope: 'project',
        mode: 'symlink',
      },
    ]);

    const replayHomeDir = await temporaryDirectory();
    const replayProjectRoot = await temporaryDirectory();
    const replayDataRoot = join(replayHomeDir, 'skills-console-data');
    await Promise.all([
      mkdir(join(replayHomeDir, '.codex'), {recursive: true}),
      mkdir(join(replayHomeDir, '.claude'), {recursive: true}),
      mkdir(join(replayProjectRoot, '.git'), {recursive: true}),
    ]);
    const replayEnvironment = {
      ...runtime.environment,
      HOME: replayHomeDir,
      XDG_CONFIG_HOME: join(replayHomeDir, '.config'),
      XDG_DATA_HOME: join(replayHomeDir, '.local/share'),
      XDG_STATE_HOME: join(replayHomeDir, '.local/state'),
    };
    const replayInventory = await buildInventory({
      cwd: replayProjectRoot,
      homeDir: replayHomeDir,
      runtimeEnvironment: replayEnvironment,
    });
    const replayPlan = buildProfileApplyPlan(
      diffProfile(exported, replayInventory),
      replayInventory,
    );
    for (const item of replayPlan) {
      if (item.command) {
        item.command.environment = replayEnvironment;
      }
    }

    const replayResult = await applyProfilePlan(replayPlan, replayInventory, {
      dataRoot: replayDataRoot,
    });
    const replayCanonical = join(replayProjectRoot, '.agents/skills/alpha-skill');
    const replayClaudeTarget = join(replayProjectRoot, '.claude/skills/alpha-skill');

    expect(replayResult.operations).toHaveLength(1);
    expect(replayResult.operations[0]?.verification.status).toBe('verified');
    expect(diffProfile(exported, replayResult.inventory).hasDrift).toBe(false);
    expect((await lstat(replayCanonical)).isDirectory()).toBe(true);
    expect((await lstat(replayClaudeTarget)).isSymbolicLink()).toBe(true);
    expect(await realpath(replayClaudeTarget)).toBe(await realpath(replayCanonical));
  }, 30_000);

  it('applies a Profile to an undetected supported Agent with a restorable snapshot', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const dataRoot = join(homeDir, 'skills-console-data');
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const runtime = bundledSkillsRuntime();
    runtime.environment = {
      ...runtime.environment,
      HOME: homeDir,
      XDG_CONFIG_HOME: join(homeDir, '.config'),
      XDG_DATA_HOME: join(homeDir, '.local/share'),
      XDG_STATE_HOME: join(homeDir, '.local/state'),
    };
    const inventory = await buildInventory({
      cwd: projectRoot,
      homeDir,
      runtimeEnvironment: runtime.environment,
    });
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'undetected-continue',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [{
        name: 'alpha-skill',
        source: fixtureSource,
        agentIds: ['continue'],
        scope: 'project',
        mode: 'copy',
      }],
    };
    const continueAgent = inventory.agents.find((agent) => agent.id === 'continue');
    const plan = buildProfileApplyPlan(diffProfile(profile, inventory), inventory);
    for (const item of plan) {
      if (item.command) {
        item.command.environment = runtime.environment;
      }
    }

    expect(continueAgent?.detected).toBe(false);
    expect(
      inventory.roots.some((root) => root.path === join(projectRoot, '.continue/skills')),
    ).toBe(false);

    const result = await applyProfilePlan(plan, inventory, {dataRoot});
    const target = join(projectRoot, '.continue/skills/alpha-skill');
    const snapshotTarget = result.operations[0]?.snapshot.targets.find(
      (item) => item.mutationPath === target,
    );

    expect(result.operations[0]?.execution.exitCode).toBe(0);
    expect(result.operations[0]?.verification.status).toBe('verified');
    expect(snapshotTarget).toMatchObject({
      allowedRoot: join(projectRoot, '.continue/skills'),
      restoreCapability: 'safe',
      before: {nodeKind: 'missing'},
      after: {nodeKind: 'directory'},
    });
    expect(
      result.inventory.agents.find((agent) => agent.id === 'continue')?.detected,
    ).toBe(true);
    expect(diffProfile(profile, result.inventory).hasDrift).toBe(false);
  }, 30_000);

  it('updates through an explicit add footprint instead of upstream dynamic Agent detection', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const dataRoot = join(homeDir, 'skills-console-data');
    await Promise.all([
      mkdir(join(homeDir, '.codex'), {recursive: true}),
      mkdir(join(homeDir, '.claude'), {recursive: true}),
      mkdir(join(homeDir, '.gemini'), {recursive: true}),
      mkdir(join(projectRoot, '.git'), {recursive: true}),
    ]);
    const runtime = bundledSkillsRuntime();
    runtime.environment = {
      ...runtime.environment,
      HOME: homeDir,
      XDG_CONFIG_HOME: join(homeDir, '.config'),
      XDG_DATA_HOME: join(homeDir, '.local/share'),
      XDG_STATE_HOME: join(homeDir, '.local/state'),
    };
    await executeOperation(
      buildInstallPlan(
        {
          source: fixtureSource,
          skillNames: ['alpha-skill'],
          agentIds: ['codex', 'claude-code'],
          scope: 'project',
          mode: 'symlink',
          cwd: projectRoot,
        },
        runtime,
      ),
      {homeDir, dataRoot},
    );
    const before = await buildInventory({
      cwd: projectRoot,
      homeDir,
      runtimeEnvironment: runtime.environment,
    });
    const plan = buildUpdatePlan(
      {
        source: fixtureSource,
        skillNames: ['alpha-skill'],
        agentIds: ['codex', 'claude-code'],
        scope: 'project',
        mode: 'symlink',
        cwd: projectRoot,
      },
      runtime,
    );
    const footprint = resolveInstallMutationFootprint(plan, before.environment);

    expect(plan.args).toContain('add');
    expect(plan.args).not.toContain('update');
    expect(footprint.paths.map((item) => item.path).sort()).toEqual([
      join(projectRoot, '.agents/skills/alpha-skill'),
      join(projectRoot, '.claude/skills/alpha-skill'),
    ]);

    const result = await executeOperation(plan, {
      homeDir,
      dataRoot,
      inventoryBefore: before,
    });

    expect(result.execution.exitCode).toBe(0);
    expect(result.verification.status).toBe('indeterminate');
    expect(result.verification.messages[0]).toContain('content revision/hash');
    await expect(
      lstat(join(projectRoot, '.gemini/skills/alpha-skill')),
    ).rejects.toThrow();
  }, 30_000);

  it('pins universal global installs to ~/.agents/skills and reports unavailable local-source metadata', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const dataRoot = join(homeDir, 'skills-console-data');
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const runtime = bundledSkillsRuntime();
    runtime.environment = {
      ...runtime.environment,
      HOME: homeDir,
      XDG_CONFIG_HOME: join(homeDir, '.config'),
      XDG_DATA_HOME: join(homeDir, '.local/share'),
      XDG_STATE_HOME: join(homeDir, '.local/state'),
    };
    const plan = buildInstallPlan(
      {
        source: fixtureSource,
        skillNames: ['alpha-skill'],
        agentIds: ['codex'],
        scope: 'user',
        mode: 'symlink',
        cwd: projectRoot,
      },
      runtime,
    );

    const result = await executeOperation(plan, {homeDir, dataRoot});
    const universalTarget = join(homeDir, '.agents/skills/alpha-skill');
    const compatibilityTarget = join(homeDir, '.codex/skills/alpha-skill');

    expect(result.execution.exitCode).toBe(0);
    expect(result.verification.status).toBe('indeterminate');
    expect(result.verification.messages[0]).toContain(
      'effective copy (normalized from requested symlink) mode',
    );
    expect(result.verification.messages[0]).toContain('source metadata is unavailable');
    expect((await lstat(universalTarget)).isDirectory()).toBe(true);
    await expect(lstat(compatibilityTarget)).rejects.toThrow();
  });

  it('keeps override-aware footprints, real global writes, snapshots, and scans aligned', async () => {
    const cases = [
      {
        name: 'CODEX_HOME',
        agentIds: ['codex'],
        overrides: (homeDir: string) => ({
          CODEX_HOME: join(homeDir, 'runtime/codex'),
        }),
        expectedPaths: (homeDir: string) => [
          join(homeDir, '.agents/skills/alpha-skill'),
        ],
        expectedScanRoots: (homeDir: string) => [
          join(homeDir, 'runtime/codex/skills'),
        ],
      },
      {
        name: 'CLAUDE_CONFIG_DIR',
        agentIds: ['claude-code'],
        overrides: (homeDir: string) => ({
          CLAUDE_CONFIG_DIR: join(homeDir, 'runtime/claude'),
        }),
        expectedPaths: (homeDir: string) => [
          join(homeDir, 'runtime/claude/skills/alpha-skill'),
        ],
        expectedScanRoots: (homeDir: string) => [
          join(homeDir, 'runtime/claude/skills'),
        ],
      },
      {
        name: 'XDG_CONFIG_HOME',
        agentIds: ['opencode', 'goose'],
        overrides: (homeDir: string) => ({
          XDG_CONFIG_HOME: join(homeDir, 'runtime/config'),
        }),
        expectedPaths: (homeDir: string) => [
          join(homeDir, '.agents/skills/alpha-skill'),
          join(homeDir, 'runtime/config/goose/skills/alpha-skill'),
        ],
        expectedScanRoots: (homeDir: string) => [
          join(homeDir, 'runtime/config/opencode/skills'),
          join(homeDir, 'runtime/config/goose/skills'),
        ],
      },
    ] as const;

    for (const contract of cases) {
      const homeDir = await temporaryDirectory();
      const projectRoot = await temporaryDirectory();
      const dataRoot = join(homeDir, 'skills-console-data');
      const overrides = contract.overrides(homeDir);
      const expectedPaths = contract.expectedPaths(homeDir).sort();
      await mkdir(join(projectRoot, '.git'), {recursive: true});
      await Promise.all(
        contract.expectedScanRoots(homeDir).map((root) =>
          mkdir(dirname(root), {recursive: true}),
        ),
      );
      const runtime = bundledSkillsRuntime();
      runtime.environment = {
        ...runtime.environment,
        HOME: homeDir,
        XDG_CONFIG_HOME: join(homeDir, '.config'),
        XDG_DATA_HOME: join(homeDir, '.local/share'),
        XDG_STATE_HOME: join(homeDir, '.local/state'),
        ...overrides,
      };
      const plan = buildInstallPlan(
        {
          source: fixtureSource,
          skillNames: ['alpha-skill'],
          agentIds: [...contract.agentIds],
          scope: 'user',
          mode: 'copy',
          cwd: projectRoot,
        },
        runtime,
      );
      const before = await buildInventory({
        cwd: projectRoot,
        homeDir,
        runtimeEnvironment: runtime.environment,
      });
      const footprint = resolveInstallMutationFootprint(plan, before.environment);

      const result = await executeOperation(plan, {homeDir, dataRoot});
      const scannedPaths = result.inventory.installations
        .filter((item) => item.skillName === 'alpha-skill' && item.scope === 'user')
        .map((item) => item.path)
        .sort();

      expect.soft(
        footprint.paths.map((item) => item.path).sort(),
        `${contract.name} footprint`,
      ).toEqual(expectedPaths);
      for (const expectedPath of expectedPaths) {
        expect.soft(
          await readFile(join(expectedPath, 'SKILL.md'), 'utf8'),
          `${contract.name} write at ${expectedPath}`,
        ).toContain('name: alpha-skill');
        expect.soft(scannedPaths, `${contract.name} post-scan`).toContain(expectedPath);
        expect.soft(result.snapshot.allowedRoots, `${contract.name} snapshot root`).toContain(
          dirname(expectedPath),
        );
        expect.soft(
          result.snapshot.targets.find((target) => target.mutationPath === expectedPath),
          `${contract.name} snapshot created path`,
        ).toMatchObject({
          before: {nodeKind: 'missing'},
          after: {nodeKind: 'directory'},
        });
      }
      for (const scanRoot of contract.expectedScanRoots(homeDir)) {
        expect.soft(
          result.inventory.roots.map((root) => root.path),
          `${contract.name} registry scan root`,
        ).toContain(scanRoot);
      }
      expect.soft(result.execution.exitCode, contract.name).toBe(0);
      expect.soft(result.verification.status, contract.name).toBe('indeterminate');
    }
  }, 30_000);

  it('covers every canonical and legacy path deleted by a bundled global universal remove', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const dataRoot = join(homeDir, 'skills-console-data');
    const codexHome = join(homeDir, 'runtime/codex');
    const canonicalPath = join(homeDir, '.agents/skills/alpha-skill');
    const legacyPath = join(codexHome, 'skills/alpha-skill');
    await Promise.all([
      mkdir(join(projectRoot, '.git'), {recursive: true}),
      mkdir(codexHome, {recursive: true}),
      mkdir(canonicalPath, {recursive: true}),
      mkdir(legacyPath, {recursive: true}),
    ]);
    const manifest =
      '---\nname: alpha-skill\ndescription: Remove contract fixture.\n---\n';
    await Promise.all([
      writeFile(join(canonicalPath, 'SKILL.md'), manifest),
      writeFile(join(legacyPath, 'SKILL.md'), manifest),
    ]);
    const runtime = bundledSkillsRuntime();
    runtime.environment = {
      ...runtime.environment,
      HOME: homeDir,
      CODEX_HOME: codexHome,
      XDG_CONFIG_HOME: join(homeDir, '.config'),
      XDG_DATA_HOME: join(homeDir, '.local/share'),
      XDG_STATE_HOME: join(homeDir, '.local/state'),
    };
    const plan = buildRemovePlan(
      {
        skillNames: ['alpha-skill'],
        agentIds: ['codex'],
        scope: 'user',
        cwd: projectRoot,
      },
      runtime,
    );
    const before = await buildInventory({
      cwd: projectRoot,
      homeDir,
      runtimeEnvironment: runtime.environment,
    });
    const footprint = resolveRemovalTargetPaths(plan, before.environment);
    const actualDeletedPaths = [canonicalPath, legacyPath].sort();

    expect(footprint.map((item) => item.path).sort()).toEqual(actualDeletedPaths);
    const result = await executeOperation(plan, {
      homeDir,
      dataRoot,
      inventoryBefore: before,
    });

    expect(result.execution.exitCode).toBe(0);
    expect(result.verification.status).toBe('verified');
    expect(
      result.snapshot.targets
        .filter((target) => target.skillName === 'alpha-skill')
        .map((target) => target.mutationPath)
        .sort(),
    ).toEqual(actualDeletedPaths);
    for (const deletedPath of actualDeletedPaths) {
      await expect(lstat(deletedPath)).rejects.toThrow();
      expect(footprint.map((item) => item.path)).toContain(deletedPath);
    }
  }, 30_000);

  it('records a bundled remove of a missing Skill as a no-op failure', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const dataRoot = join(homeDir, 'skills-console-data');
    await Promise.all([
      mkdir(join(homeDir, '.codex'), {recursive: true}),
      mkdir(join(projectRoot, '.git'), {recursive: true}),
    ]);
    const runtime = bundledSkillsRuntime();
    runtime.environment = {
      ...runtime.environment,
      HOME: homeDir,
      XDG_CONFIG_HOME: join(homeDir, '.config'),
      XDG_DATA_HOME: join(homeDir, '.local/share'),
      XDG_STATE_HOME: join(homeDir, '.local/state'),
    };
    const result = await executeOperation(
      buildRemovePlan(
        {
          skillNames: ['missing-skill'],
          agentIds: ['codex'],
          scope: 'project',
          cwd: projectRoot,
        },
        runtime,
      ),
      {homeDir, dataRoot},
    );

    expect(result.execution.exitCode).toBe(0);
    expect(result.verification.status).toBe('failed');
    expect(result.verification.messages[0]).toContain(
      'without changing any snapshotted target',
    );
    expect(result.record.status).toBe('failed');
  }, 30_000);

  it('removes one independent project Agent while preserving another canonical install', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const dataRoot = join(homeDir, 'skills-console-data');
    await Promise.all([
      mkdir(join(homeDir, '.codex'), {recursive: true}),
      mkdir(join(homeDir, '.claude'), {recursive: true}),
      mkdir(join(projectRoot, '.git'), {recursive: true}),
    ]);
    const runtime = bundledSkillsRuntime();
    runtime.environment = {
      ...runtime.environment,
      HOME: homeDir,
      XDG_CONFIG_HOME: join(homeDir, '.config'),
      XDG_DATA_HOME: join(homeDir, '.local/share'),
      XDG_STATE_HOME: join(homeDir, '.local/state'),
    };
    await executeOperation(
      buildInstallPlan(
        {
          source: fixtureSource,
          skillNames: ['alpha-skill'],
          agentIds: ['codex', 'claude-code'],
          scope: 'project',
          mode: 'copy',
          cwd: projectRoot,
        },
        runtime,
      ),
      {homeDir, dataRoot},
    );
    const before = await buildInventory({
      cwd: projectRoot,
      homeDir,
      runtimeEnvironment: runtime.environment,
    });
    const canonical = join(projectRoot, '.agents/skills/alpha-skill');
    const claudeTarget = join(projectRoot, '.claude/skills/alpha-skill');
    const result = await executeOperation(
      buildRemovePlan(
        {
          skillNames: ['alpha-skill'],
          agentIds: ['claude-code'],
          scope: 'project',
          cwd: projectRoot,
        },
        runtime,
      ),
      {homeDir, dataRoot, inventoryBefore: before},
    );

    expect(result.verification.status).toBe('verified');
    expect(await readFile(join(canonical, 'SKILL.md'), 'utf8')).toContain(
      'name: alpha-skill',
    );
    await expect(lstat(claudeTarget)).rejects.toThrow();
  }, 30_000);

  it('blocks partial global removal before the bundled CLI can erase shared provenance', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const dataRoot = join(homeDir, 'skills-console-data');
    const stateHome = join(homeDir, '.local/state');
    await Promise.all([
      mkdir(join(homeDir, '.codex'), {recursive: true}),
      mkdir(join(homeDir, '.claude'), {recursive: true}),
      mkdir(join(projectRoot, '.git'), {recursive: true}),
    ]);
    const runtime = bundledSkillsRuntime();
    runtime.environment = {
      ...runtime.environment,
      HOME: homeDir,
      XDG_CONFIG_HOME: join(homeDir, '.config'),
      XDG_DATA_HOME: join(homeDir, '.local/share'),
      XDG_STATE_HOME: stateHome,
    };
    await executeOperation(
      buildInstallPlan(
        {
          source: fixtureSource,
          skillNames: ['alpha-skill'],
          agentIds: ['codex', 'claude-code'],
          scope: 'user',
          mode: 'copy',
          cwd: projectRoot,
        },
        runtime,
      ),
      {homeDir, dataRoot},
    );
    const lockPath = join(stateHome, 'skills/.skill-lock.json');
    await mkdir(dirname(lockPath), {recursive: true});
    await writeFile(
      lockPath,
      `${JSON.stringify({
        version: 3,
        skills: {
          'alpha-skill': {
            source: 'owner/repo',
            sourceUrl: 'https://github.com/owner/repo.git',
          },
        },
      }, null, 2)}\n`,
    );
    const before = await buildInventory({
      cwd: projectRoot,
      homeDir,
      runtimeEnvironment: runtime.environment,
    });
    const lockBefore = await readFile(lockPath, 'utf8');

    await expect(
      executeOperation(
        buildRemovePlan(
          {
            skillNames: ['alpha-skill'],
            agentIds: ['claude-code'],
            scope: 'user',
            cwd: projectRoot,
          },
          runtime,
        ),
        {homeDir, dataRoot, inventoryBefore: before},
      ),
    ).rejects.toMatchObject({code: 'REMOVE_GLOBAL_PROVENANCE_CONFLICT'});
    expect(await readFile(lockPath, 'utf8')).toBe(lockBefore);
    expect(await readFile(join(homeDir, '.agents/skills/alpha-skill/SKILL.md'), 'utf8'))
      .toContain('name: alpha-skill');
    expect(await readFile(join(homeDir, '.claude/skills/alpha-skill/SKILL.md'), 'utf8'))
      .toContain('name: alpha-skill');
  }, 30_000);

  it('fails closed before a shared-root install can overwrite a blocked unknown source', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const dataRoot = join(homeDir, 'skills-console-data');
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    const unknownPath = join(projectRoot, '.agents/skills/alpha-skill');
    await mkdir(unknownPath, {recursive: true});
    await writeFile(
      join(unknownPath, 'SKILL.md'),
      `---\nname: alpha-skill\ndescription: Unknown original source.\n---\n`,
    );
    const inventory = await buildInventory({cwd: projectRoot, homeDir});
    const profile: SkillsProfile = {
      schemaVersion: 1,
      name: 'blocked-shared-root',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [
        {
          name: 'alpha-skill',
          source: fixtureSource,
          agentIds: ['codex', 'gemini-cli'],
          scope: 'project',
          mode: 'copy',
        },
      ],
    };
    const diff = diffProfile(profile, inventory);
    const plan = buildProfileApplyPlan(diff, inventory);
    const entry = diff.entries[0]!;

    expect(entry.actionableAgentIds).toEqual([]);
    expect(entry.blockedAgentIds).toEqual(['codex', 'gemini-cli']);
    for (const item of plan) {
      if (item.command) {
        item.command.environment = {
          ...item.command.environment,
          HOME: homeDir,
          XDG_CONFIG_HOME: join(homeDir, '.config'),
          XDG_DATA_HOME: join(homeDir, '.local/share'),
          XDG_STATE_HOME: join(homeDir, '.local/state'),
        };
      }
    }
    const before = await readFile(join(unknownPath, 'SKILL.md'), 'utf8');
    const result = await applyProfilePlan(plan, inventory, {dataRoot});
    const after = await readFile(join(unknownPath, 'SKILL.md'), 'utf8');

    expect.soft(after).toBe(before);
    expect.soft(plan.filter((item) => item.command)).toHaveLength(0);
    expect.soft(result.operations).toHaveLength(0);
    expect.soft(result.skipped).toEqual([
      expect.objectContaining({
        action: 'skip',
        entry: expect.objectContaining({skillName: 'alpha-skill'}),
      }),
    ]);
  });
});
