import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, describe, expect, it} from 'vitest';

import {
  buildDoctorFixPlan,
  executeDoctorFix,
} from '../src/application/doctor-fixes.js';
import {buildInventory} from '../src/application/build-inventory.js';
import {restoreHistoryOperation} from '../src/application/restore-operation.js';

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, {recursive: true, force: true})));
});

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'skills-console-doctor-'));
  temporaryPaths.push(path);
  return path;
}

describe('Doctor fixes', () => {
  it('renames a mismatched mutable directory and can restore it', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const dataRoot = join(homeDir, 'data');
    const originalPath = join(projectRoot, '.agents/skills/wrong-directory');
    const targetPath = join(projectRoot, '.agents/skills/correct-name');
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    await mkdir(originalPath, {recursive: true});
    await writeFile(
      join(originalPath, 'SKILL.md'),
      `---\nname: correct-name\ndescription: Doctor fix test.\n---\n`,
    );
    const inventory = await buildInventory({cwd: projectRoot, homeDir});
    const diagnostic = inventory.diagnostics.find(
      (item) => item.code === 'name-directory-mismatch',
    );
    expect(diagnostic).toBeDefined();

    const fix = await buildDoctorFixPlan(diagnostic!, inventory);
    expect(fix?.targetPath).toBe(targetPath);
    const result = await executeDoctorFix(fix!, inventory, dataRoot);

    await expect(stat(originalPath)).rejects.toThrow();
    expect(await readFile(join(targetPath, 'SKILL.md'), 'utf8')).toContain('correct-name');
    expect(result.record.verificationStatus).toBe('verified');

    await restoreHistoryOperation(result.record, result.inventory.environment, dataRoot);
    expect(await readFile(join(originalPath, 'SKILL.md'), 'utf8')).toContain('correct-name');
    await expect(stat(targetPath)).rejects.toThrow();
  });

  it('does not offer a speculative fix for invalid manifest content', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const skillPath = join(projectRoot, '.agents/skills/invalid-skill');
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    await mkdir(skillPath, {recursive: true});
    await writeFile(join(skillPath, 'SKILL.md'), '# missing frontmatter');
    const inventory = await buildInventory({cwd: projectRoot, homeDir});
    const diagnostic = inventory.diagnostics.find((item) => item.code === 'invalid-manifest');

    expect(await buildDoctorFixPlan(diagnostic!, inventory)).toBeUndefined();
  });
});
