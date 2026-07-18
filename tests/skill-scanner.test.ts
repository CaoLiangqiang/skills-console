import {
  mkdtemp,
  mkdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, describe, expect, it} from 'vitest';

import {scanSkillRoot} from '../src/adapters/filesystem/skill-scanner.js';
import type {SkillRoot} from '../src/domain/types.js';

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, {recursive: true, force: true})));
});

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'skills-console-'));
  temporaryPaths.push(path);
  return path;
}

async function writeSkill(root: string, name: string, manifestName = name): Promise<string> {
  const path = join(root, name);
  await mkdir(path, {recursive: true});
  await writeFile(
    join(path, 'SKILL.md'),
    `---\nname: ${manifestName}\ndescription: ${name} test skill.\n---\n`,
  );
  return path;
}

function root(path: string): SkillRoot {
  return {
    id: `user:${path}`,
    path,
    scope: 'user',
    kind: 'agent',
    agentIds: ['codex'],
    exists: true,
    readable: true,
    writable: true,
    mutable: true,
    maxDepth: 5,
    excludedDirectoryNames: [],
  };
}

describe('scanSkillRoot', () => {
  it('finds nested skills and reports name mismatches', async () => {
    const path = await temporaryDirectory();
    await writeSkill(path, 'correct-name');
    await writeSkill(join(path, '.system'), 'folder-name', 'manifest-name');

    const result = await scanSkillRoot(root(path));

    expect(result.installations.map((item) => item.skillName)).toEqual([
      'correct-name',
      'manifest-name',
    ]);
    expect(result.installations.map((item) => item.inventoryName)).toEqual([
      'correct-name',
      'manifest-name',
    ]);
    expect(result.diagnostics.some((item) => item.code === 'name-directory-mismatch')).toBe(true);
  });

  it('uses a stable plugin namespace without changing the manifest Skill name', async () => {
    const path = await temporaryDirectory();
    await writeSkill(
      join(path, 'openai-curated-remote/data-analytics/1.0.0/skills'),
      'index',
    );
    await writeSkill(
      join(path, 'openai-curated-remote/product-design/2.0.0/skills'),
      'index',
    );
    const invalidPath = join(
      path,
      'openai-curated-remote/data-analytics/1.0.0/skills/invalid-index',
    );
    await mkdir(invalidPath, {recursive: true});
    await writeFile(
      join(invalidPath, 'SKILL.md'),
      `---\nname: index\ndescription: ${'x'.repeat(1025)}\n---\n`,
    );

    const result = await scanSkillRoot({
      ...root(path),
      kind: 'plugin-cache',
      mutable: false,
      maxDepth: 9,
    });

    expect(
      result.installations.map((item) => ({
        inventoryName: item.inventoryName,
        skillName: item.skillName,
      })),
    ).toEqual([
      {inventoryName: 'data-analytics:index', skillName: 'index'},
      {inventoryName: 'data-analytics:index', skillName: 'index'},
      {inventoryName: 'product-design:index', skillName: 'index'},
    ]);
    expect(
      result.diagnostics.find((item) => item.code === 'invalid-manifest')?.skillName,
    ).toBe('data-analytics:index');
  });

  it('follows a skill symlink and records its link type', async () => {
    const path = await temporaryDirectory();
    const sourceRoot = await temporaryDirectory();
    const source = await writeSkill(sourceRoot, 'linked-skill');
    await symlink(source, join(path, 'linked-skill'), 'dir');

    const result = await scanSkillRoot(root(path));

    expect(result.installations).toHaveLength(1);
    expect(result.installations[0]?.linkKind).toBe('symlink');
    expect(result.installations[0]?.realPath).toBe(await realpath(source));
  });

  it('marks installations read-only when the root is not writable', async () => {
    const path = await temporaryDirectory();
    await writeSkill(path, 'read-only-skill');

    const result = await scanSkillRoot({...root(path), writable: false});

    expect(result.installations).toHaveLength(1);
    expect(result.installations[0]?.mutable).toBe(false);
  });

  it('sanitizes manifest source credentials at the Inventory boundary', async () => {
    const path = await temporaryDirectory();
    const skillPath = join(path, 'credentialed-skill');
    await mkdir(skillPath, {recursive: true});
    await writeFile(
      join(skillPath, 'SKILL.md'),
      [
        '---',
        'name: credentialed-skill',
        'description: Credential sanitization fixture.',
        'source: "https://user:super-secret@example.com/team/repo.git?token=top-secret&ref=main"',
        '---',
        '',
      ].join('\n'),
    );

    const result = await scanSkillRoot(root(path));
    const source = result.installations[0]?.source;

    expect(source).toBe('https://example.com/team/repo.git?ref=main');
    expect(source).not.toContain('super-secret');
    expect(source).not.toContain('top-secret');
    expect(source).not.toContain('***');
  });

  it('reports broken symbolic links as diagnostics', async () => {
    const path = await temporaryDirectory();
    await symlink(join(path, 'missing'), join(path, 'broken'), 'dir');

    const result = await scanSkillRoot(root(path));

    expect(result.installations).toEqual([]);
    expect(result.diagnostics.some((item) => item.code === 'broken-symlink')).toBe(true);
  });
});
