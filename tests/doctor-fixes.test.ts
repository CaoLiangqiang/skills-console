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
import {OperationError} from '../src/domain/operation-errors.js';
import {acquireDataRootWriteLease} from '../src/platform/write-lock.js';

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
  it('renames a mismatched mutable directory and restores it from Snapshot v2', async () => {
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
    const lease = await acquireDataRootWriteLease(dataRoot, {
      operationId: 'doctor-test',
      operationKind: 'test',
      cwd: projectRoot,
    });
    const result = await executeDoctorFix(fix!, inventory, dataRoot, {lease});

    await expect(stat(originalPath)).rejects.toThrow();
    expect(await readFile(join(targetPath, 'SKILL.md'), 'utf8')).toContain('correct-name');
    expect(result.record.verificationStatus).toBe('verified');

    const restored = await restoreHistoryOperation(
      result.record,
      result.inventory.environment,
      dataRoot,
      {lease},
    );
    expect(restored.record.status).toBe('restored');
    expect(await readFile(join(originalPath, 'SKILL.md'), 'utf8')).toContain('correct-name');
    await expect(stat(targetPath)).rejects.toThrow();
    await lease.release();
  });

  it('rejects a stale repair plan after the diagnostic changes while waiting for the lease', async () => {
    const homeDir = await temporaryDirectory();
    const projectRoot = await temporaryDirectory();
    const dataRoot = join(homeDir, 'data');
    const originalPath = join(projectRoot, '.agents/skills/wrong-directory');
    const oldTargetPath = join(projectRoot, '.agents/skills/correct-name');
    await mkdir(join(homeDir, '.codex'), {recursive: true});
    await mkdir(join(projectRoot, '.git'), {recursive: true});
    await mkdir(originalPath, {recursive: true});
    await writeFile(
      join(originalPath, 'SKILL.md'),
      `---\nname: correct-name\ndescription: Doctor stale fixture.\n---\n`,
    );
    const inventory = await buildInventory({cwd: projectRoot, homeDir});
    const diagnostic = inventory.diagnostics.find(
      (item) => item.code === 'name-directory-mismatch',
    )!;
    const fix = await buildDoctorFixPlan(diagnostic, inventory);
    await writeFile(
      join(originalPath, 'SKILL.md'),
      `---\nname: changed-name\ndescription: Changed while waiting.\n---\n`,
    );

    try {
      await executeDoctorFix(fix!, inventory, dataRoot);
      throw new Error('Expected Doctor stale-plan rejection.');
    } catch (caught) {
      expect(caught).toBeInstanceOf(OperationError);
      expect((caught as OperationError).code).toBe('DOCTOR_PLAN_STALE');
    }

    expect(await readFile(join(originalPath, 'SKILL.md'), 'utf8')).toContain('changed-name');
    await expect(stat(oldTargetPath)).rejects.toThrow();
    await expect(stat(join(projectRoot, '.agents/skills/changed-name'))).rejects.toThrow();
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
