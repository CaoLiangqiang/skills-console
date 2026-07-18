import {execFile} from 'node:child_process';
import {chmod, mkdtemp, mkdir, rm, symlink, unlink, utimes, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

import {afterEach, describe, expect, it} from 'vitest';

import {
  FilesystemFingerprintError,
  fingerprintFilesystemPath,
} from '../src/platform/filesystem-fingerprint.js';

const temporaryPaths: string[] = [];
const execFileAsync = promisify(execFile);

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, {recursive: true, force: true})));
});

async function temporaryDirectory(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'skills-console-fingerprint-'));
  temporaryPaths.push(path);
  return path;
}

async function expectFingerprintCode(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  try {
    await promise;
    throw new Error(`Expected ${code}.`);
  } catch (caught) {
    expect(caught).toBeInstanceOf(FilesystemFingerprintError);
    expect((caught as FilesystemFingerprintError).code).toBe(code);
  }
}

describe('sha256-tree-v1 filesystem fingerprints', () => {
  it('returns one stable representation for a missing path', async () => {
    const root = await temporaryDirectory();
    const missing = join(root, 'missing');

    const first = await fingerprintFilesystemPath(missing);
    const second = await fingerprintFilesystemPath(missing);

    expect(first).toEqual(second);
    expect(first).toMatchObject({nodeKind: 'missing', entryCount: 0, byteCount: 0});
  });

  it('hashes file contents and executable bits, but not mtime', async () => {
    const root = await temporaryDirectory();
    const path = join(root, 'SKILL.md');
    await writeFile(path, 'first');
    await chmod(path, 0o644);
    const initial = await fingerprintFilesystemPath(path);

    await utimes(path, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-02T00:00:00Z'));
    const timestampOnly = await fingerprintFilesystemPath(path);
    expect(timestampOnly.digest).toBe(initial.digest);

    await chmod(path, 0o744);
    const executable = await fingerprintFilesystemPath(path);
    expect(executable.digest).not.toBe(initial.digest);

    await writeFile(path, 'second');
    const changed = await fingerprintFilesystemPath(path);
    expect(changed.digest).not.toBe(executable.digest);
    expect(changed).toMatchObject({nodeKind: 'file', entryCount: 1, byteCount: 6});
  });

  it('walks directories deterministically and detects descendant content changes', async () => {
    const root = await temporaryDirectory();
    await mkdir(join(root, 'nested'));
    await writeFile(join(root, 'z.txt'), 'z');
    await writeFile(join(root, 'a.txt'), 'a');
    await writeFile(join(root, 'nested', 'value.txt'), 'before');

    const first = await fingerprintFilesystemPath(root);
    const second = await fingerprintFilesystemPath(root);
    expect(second).toEqual(first);
    expect(first).toMatchObject({nodeKind: 'directory', entryCount: 5, byteCount: 8});

    await writeFile(join(root, 'nested', 'value.txt'), 'after');
    expect((await fingerprintFilesystemPath(root)).digest).not.toBe(first.digest);
  });

  it('records symlink text without following the target', async () => {
    const root = await temporaryDirectory();
    const targets = await temporaryDirectory();
    const firstTarget = join(targets, 'first.txt');
    const secondTarget = join(targets, 'second.txt');
    const link = join(root, 'linked');
    await writeFile(firstTarget, 'one');
    await writeFile(secondTarget, 'two');
    await symlink(firstTarget, link);

    const directoryBefore = await fingerprintFilesystemPath(root);
    const linkFingerprint = await fingerprintFilesystemPath(link);
    expect(linkFingerprint).toMatchObject({nodeKind: 'symlink', linkTarget: firstTarget});

    await writeFile(firstTarget, 'changed target contents');
    expect((await fingerprintFilesystemPath(root)).digest).toBe(directoryBefore.digest);

    await unlink(link);
    await symlink(secondTarget, link);
    expect((await fingerprintFilesystemPath(root)).digest).not.toBe(directoryBefore.digest);
  });

  it('fingerprints special nodes so restore policy can mark them unsupported', async () => {
    const root = await temporaryDirectory();
    const socketPath = join(root, 'events.fifo');
    await execFileAsync('mkfifo', [socketPath]);

    expect(await fingerprintFilesystemPath(socketPath)).toMatchObject({
      nodeKind: 'special',
      entryCount: 1,
      byteCount: 0,
    });
  });

  it('fails closed on entry and byte limits', async () => {
    const root = await temporaryDirectory();
    await writeFile(join(root, 'one.txt'), '1234');

    await expectFingerprintCode(
      fingerprintFilesystemPath(root, {maxEntries: 1}),
      'FINGERPRINT_LIMIT_EXCEEDED',
    );
    await expectFingerprintCode(
      fingerprintFilesystemPath(join(root, 'one.txt'), {maxBytes: 3}),
      'FINGERPRINT_LIMIT_EXCEEDED',
    );
  });

  it('reports permission denial explicitly', async () => {
    const root = await temporaryDirectory();
    const path = join(root, 'private.txt');
    await writeFile(path, 'secret');
    await chmod(path, 0o000);
    try {
      await expectFingerprintCode(
        fingerprintFilesystemPath(path),
        'FINGERPRINT_PERMISSION_DENIED',
      );
    } finally {
      await chmod(path, 0o600);
    }
  });
});
