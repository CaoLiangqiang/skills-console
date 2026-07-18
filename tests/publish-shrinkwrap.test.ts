import {access, mkdtemp, readFile, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

import {describe, expect, it} from 'vitest';

const execFileAsync = promisify(execFile);
const scriptPath = resolve('scripts/publish-shrinkwrap.mjs');

async function fixtureRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'skills-console-shrinkwrap-'));
  const manifest = {
    name: 'fixture-package',
    version: '1.0.0',
    dependencies: {runtime: '1.0.0'},
    devDependencies: {devtool: '1.0.0'},
  };
  const lock = {
    name: manifest.name,
    version: manifest.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': manifest,
      'node_modules/runtime': {version: '1.0.0'},
      'node_modules/runtime-optional': {version: '1.0.0', optional: true},
      'node_modules/devtool': {version: '1.0.0', dev: true},
      'node_modules/dev-optional': {version: '1.0.0', dev: true, optional: true},
    },
  };
  await Promise.all([
    writeFile(join(root, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`),
    writeFile(join(root, 'package-lock.json'), `${JSON.stringify(lock, null, 2)}\n`),
  ]);
  return root;
}

async function run(root: string, command: 'prepare' | 'cleanup'): Promise<void> {
  await execFileAsync(process.execPath, [scriptPath, command], {
    env: {...process.env, SKILLS_CONSOLE_PACKAGE_ROOT: root},
  });
}

async function doesNotExist(path: string): Promise<boolean> {
  try {
    await access(path);
    return false;
  } catch {
    return true;
  }
}

describe('publish shrinkwrap lifecycle', () => {
  it('packs only production and production-optional dependencies, then cleans up', async () => {
    const root = await fixtureRoot();

    await run(root, 'prepare');

    const shrinkwrap = JSON.parse(
      await readFile(join(root, 'npm-shrinkwrap.json'), 'utf8'),
    ) as {
      packages: Record<string, {dev?: boolean; devDependencies?: unknown}>;
    };
    expect(Object.keys(shrinkwrap.packages)).toEqual([
      '',
      'node_modules/runtime',
      'node_modules/runtime-optional',
    ]);
    expect(shrinkwrap.packages['']?.devDependencies).toBeUndefined();
    expect(Object.values(shrinkwrap.packages).some((entry) => entry.dev === true)).toBe(false);
    expect((await stat(join(root, 'npm-shrinkwrap.json'))).mode & 0o777).toBe(0o644);

    await run(root, 'cleanup');

    expect(await doesNotExist(join(root, 'npm-shrinkwrap.json'))).toBe(true);
    expect(await doesNotExist(join(root, '.publish-shrinkwrap-state.json'))).toBe(true);
  });

  it('refuses to replace or remove an unowned shrinkwrap', async () => {
    const root = await fixtureRoot();
    const foreignShrinkwrap = '{"foreign":true}\n';
    await writeFile(join(root, 'npm-shrinkwrap.json'), foreignShrinkwrap);

    await expect(run(root, 'prepare')).rejects.toThrow(
      'Refusing to replace an npm-shrinkwrap.json',
    );
    await expect(run(root, 'cleanup')).rejects.toThrow(
      'Refusing to remove an unmarked npm-shrinkwrap.json',
    );
    expect(await readFile(join(root, 'npm-shrinkwrap.json'), 'utf8')).toBe(
      foreignShrinkwrap,
    );
  });

  it('does not claim an identical but unmarked production shrinkwrap', async () => {
    const root = await fixtureRoot();
    await run(root, 'prepare');
    const generated = await readFile(join(root, 'npm-shrinkwrap.json'), 'utf8');
    await run(root, 'cleanup');
    await writeFile(join(root, 'npm-shrinkwrap.json'), generated);

    await expect(run(root, 'prepare')).rejects.toThrow(
      'Refusing to replace an npm-shrinkwrap.json',
    );
    expect(await readFile(join(root, 'npm-shrinkwrap.json'), 'utf8')).toBe(
      generated,
    );
  });
});
