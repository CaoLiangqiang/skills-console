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

async function writeSkill(
  path: string,
  description: string,
  name = 'shared-skill',
): Promise<void> {
  await mkdir(path, {recursive: true});
  await writeFile(
    join(path, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n`,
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

  it('associates universal Agents with global symlink installs in the shared user root', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await Promise.all([
      mkdir(join(homeDir, '.codex'), {recursive: true}),
      mkdir(join(homeDir, '.gemini'), {recursive: true}),
      mkdir(join(homeDir, '.cursor'), {recursive: true}),
      mkdir(join(homeDir, '.copilot'), {recursive: true}),
      mkdir(join(homeDir, '.config/opencode'), {recursive: true}),
      mkdir(join(projectRoot, '.git'), {recursive: true}),
    ]);
    await writeSkill(join(homeDir, '.agents/skills/shared-skill'), 'Universal global install.');

    const inventory = await buildInventory({cwd: projectRoot, homeDir});
    const installation = inventory.installations.find(
      (item) => item.skillName === 'shared-skill' && item.scope === 'user',
    );

    expect(installation?.agentIds).toEqual([
      'codex',
      'cursor',
      'gemini-cli',
      'github-copilot',
      'opencode',
    ]);
  });

  it('keeps same-named Skills from different plugins in separate Inventory groups', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    await writeSkill(
      join(
        homeDir,
        '.codex/plugins/cache/openai-curated-remote/data-analytics/1.0.0/skills/index',
      ),
      'Data Analytics router.',
      'index',
    );
    await writeSkill(
      join(
        homeDir,
        '.codex/plugins/cache/openai-curated-remote/product-design/2.0.0/skills/index',
      ),
      'Product Design router.',
      'index',
    );
    await writeSkill(
      join(projectRoot, '.agents/skills/index'),
      'Project-local router.',
      'index',
    );

    const inventory = await buildInventory({cwd: projectRoot, homeDir});

    expect(inventory.skills.map((item) => item.name)).toEqual([
      'data-analytics:index',
      'index',
      'product-design:index',
    ]);
    expect(
      inventory.installations
        .filter((item) => item.rootKind === 'plugin-cache')
        .map((item) => ({
          inventoryName: item.inventoryName,
          skillName: item.skillName,
        })),
    ).toEqual([
      {inventoryName: 'data-analytics:index', skillName: 'index'},
      {inventoryName: 'product-design:index', skillName: 'index'},
    ]);
    expect(
      inventory.diagnostics.some((item) => item.code === 'duplicate-effective-skill'),
    ).toBe(false);
  });

  it('still reports two physical versions of the same plugin Skill', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    for (const version of ['1.0.0', '2.0.0']) {
      await writeSkill(
        join(
          homeDir,
          `.codex/plugins/cache/openai-curated-remote/data-analytics/${version}/skills/index`,
        ),
        `Data Analytics router ${version}.`,
        'index',
      );
    }

    const inventory = await buildInventory({cwd: projectRoot, homeDir});
    const duplicate = inventory.diagnostics.find(
      (item) => item.code === 'duplicate-effective-skill',
    );

    expect(inventory.skills.map((item) => item.name)).toEqual([
      'data-analytics:index',
    ]);
    expect(duplicate?.skillName).toBe('data-analytics:index');
    expect(duplicate?.message).toContain('codex:data-analytics:index');
    expect(duplicate?.path).toContain(
      '.codex/plugins/cache/openai-curated-remote/data-analytics/',
    );
  });

  it('scans global Agent roots from the effective child environment', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const codexHome = join(homeDir, 'runtime/codex');
    const claudeHome = join(homeDir, 'runtime/claude');
    const configHome = join(homeDir, 'runtime/config');
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    await Promise.all([
      writeSkill(
        join(codexHome, 'skills/codex-skill'),
        'Codex override.',
        'codex-skill',
      ),
      writeSkill(
        join(claudeHome, 'skills/claude-skill'),
        'Claude override.',
        'claude-skill',
      ),
      writeSkill(
        join(configHome, 'opencode/skills/opencode-skill'),
        'OpenCode override.',
        'opencode-skill',
      ),
      writeSkill(
        join(configHome, 'goose/skills/goose-skill'),
        'Goose override.',
        'goose-skill',
      ),
    ]);

    const inventory = await buildInventory({
      cwd: projectRoot,
      homeDir,
      runtimeEnvironment: {
        HOME: homeDir,
        CODEX_HOME: codexHome,
        CLAUDE_CONFIG_DIR: claudeHome,
        XDG_CONFIG_HOME: configHome,
      },
    });

    expect(
      inventory.installations.map((item) => item.path).sort(),
    ).toEqual([
      join(claudeHome, 'skills/claude-skill'),
      join(codexHome, 'skills/codex-skill'),
      join(configHome, 'goose/skills/goose-skill'),
      join(configHome, 'opencode/skills/opencode-skill'),
    ].sort());
    expect(
      inventory.roots
        .filter((root) => root.exists)
        .map((root) => root.path)
        .filter((path) => path.startsWith(join(homeDir, 'runtime')))
        .sort(),
    ).toEqual([
      join(claudeHome, 'skills'),
      join(codexHome, 'skills'),
      join(configHome, 'goose/skills'),
      join(configHome, 'opencode/skills'),
    ].sort());
  });
});
