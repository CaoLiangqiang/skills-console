import {randomUUID} from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import {join} from 'node:path';

function isErrno(caught: unknown, code: string): boolean {
  return caught instanceof Error && 'code' in caught && caught.code === code;
}

function assertOwned(stats: Awaited<ReturnType<typeof lstat>>, path: string): void {
  const getuid = process.getuid;
  if (getuid && stats.uid !== getuid()) {
    throw new Error(`Private store path is owned by another user: ${path}`);
  }
}

async function assertRealDirectory(path: string): Promise<void> {
  const stats = await lstat(path);
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new Error(`Private store path must be a real directory: ${path}`);
  }
  assertOwned(stats, path);
}

export async function ensurePrivateDataDirectory(
  dataRoot: string,
  segments: string[] = [],
): Promise<string> {
  await mkdir(dataRoot, {recursive: true, mode: 0o700});
  await assertRealDirectory(dataRoot);
  await chmod(dataRoot, 0o700);
  let current = dataRoot;
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || segment.includes('/') || segment.includes('\\')) {
      throw new Error(`Invalid private store path segment: ${segment}`);
    }
    current = join(current, segment);
    try {
      await mkdir(current, {mode: 0o700});
    } catch (caught) {
      if (!isErrno(caught, 'EEXIST')) {
        throw caught;
      }
    }
    await assertRealDirectory(current);
    await chmod(current, 0o700);
  }
  return current;
}

export async function assertPrivateDataDirectory(
  dataRoot: string,
  segments: string[] = [],
): Promise<string> {
  let current = dataRoot;
  await assertRealDirectory(current);
  for (const segment of segments) {
    current = join(current, segment);
    await assertRealDirectory(current);
  }
  return current;
}

async function assertReplaceableFile(path: string): Promise<void> {
  try {
    const stats = await lstat(path);
    if (!stats.isFile() || stats.isSymbolicLink() || stats.nlink !== 1) {
      throw new Error(`Private store file must be a regular single-link file: ${path}`);
    }
    assertOwned(stats, path);
  } catch (caught) {
    if (!isErrno(caught, 'ENOENT')) {
      throw caught;
    }
  }
}

export async function atomicWritePrivateFile(
  directory: string,
  filename: string,
  contents: string | Uint8Array,
): Promise<void> {
  await assertRealDirectory(directory);
  const finalPath = join(directory, filename);
  await assertReplaceableFile(finalPath);
  const temporaryPath = join(directory, `.${filename}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporaryPath, contents, {mode: 0o600, flag: 'wx'});
    await assertRealDirectory(directory);
    await assertReplaceableFile(finalPath);
    await rename(temporaryPath, finalPath);
  } catch (caught) {
    await rm(temporaryPath, {force: true});
    throw caught;
  }
}

export async function readPrivateFile(
  directory: string,
  filename: string,
): Promise<string> {
  await assertRealDirectory(directory);
  const path = join(directory, filename);
  const stats = await lstat(path);
  if (!stats.isFile() || stats.isSymbolicLink() || stats.nlink !== 1) {
    throw new Error(`Refusing to read non-regular private store file: ${path}`);
  }
  assertOwned(stats, path);
  return readFile(path, 'utf8');
}
