import {createHash} from 'node:crypto';
import type {BigIntStats} from 'node:fs';
import {
  lstat,
  readFile,
  readdir,
  readlink,
} from 'node:fs/promises';
import {join, relative, sep} from 'node:path';

import type {
  FilesystemFingerprint,
  FingerprintNodeKind,
} from '../domain/operations.js';

const DEFAULT_MAX_ENTRIES = 10_000;
const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;

export type FilesystemFingerprintErrorCode =
  | 'FINGERPRINT_PERMISSION_DENIED'
  | 'FINGERPRINT_LIMIT_EXCEEDED'
  | 'FINGERPRINT_UNSUPPORTED_NODE'
  | 'FINGERPRINT_CHANGED_DURING_READ'
  | 'FINGERPRINT_IO_ERROR';

export class FilesystemFingerprintError extends Error {
  readonly code: FilesystemFingerprintErrorCode;
  readonly path: string;

  constructor(
    code: FilesystemFingerprintErrorCode,
    path: string,
    message: string,
    options: {cause?: unknown} = {},
  ) {
    super(message, options.cause === undefined ? undefined : {cause: options.cause});
    this.name = 'FilesystemFingerprintError';
    this.code = code;
    this.path = path;
  }
}

export interface FilesystemFingerprintOptions {
  maxEntries?: number;
  maxBytes?: number;
  rejectSpecialNodes?: boolean;
}

interface FingerprintState {
  rootPath: string;
  maxEntries: number;
  maxBytes: number;
  entryCount: number;
  byteCount: number;
  records: Array<Array<string | number>>;
  rootLinkTarget?: string;
  rejectSpecialNodes: boolean;
}

function isErrno(caught: unknown, code: string): boolean {
  return caught instanceof Error && 'code' in caught && caught.code === code;
}

function normalizedRelativePath(rootPath: string, path: string): string {
  const value = relative(rootPath, path);
  return value ? value.split(sep).join('/') : '.';
}

function digest(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

function sameStats(before: BigIntStats, after: BigIntStats): boolean {
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.mode === after.mode &&
    before.size === after.size &&
    before.mtimeNs === after.mtimeNs &&
    before.ctimeNs === after.ctimeNs
  );
}

function nodeKind(stats: BigIntStats): FingerprintNodeKind {
  if (stats.isFile()) {
    return 'file';
  }
  if (stats.isDirectory()) {
    return 'directory';
  }
  if (stats.isSymbolicLink()) {
    return 'symlink';
  }
  return 'special';
}

function specialKind(stats: BigIntStats): string {
  if (stats.isSocket()) {
    return 'socket';
  }
  if (stats.isFIFO()) {
    return 'fifo';
  }
  if (stats.isCharacterDevice()) {
    return 'character-device';
  }
  if (stats.isBlockDevice()) {
    return 'block-device';
  }
  return 'other';
}

function countEntry(state: FingerprintState, path: string): void {
  state.entryCount += 1;
  if (state.entryCount > state.maxEntries) {
    throw new FilesystemFingerprintError(
      'FINGERPRINT_LIMIT_EXCEEDED',
      path,
      `Fingerprint entry limit exceeded (${state.maxEntries}).`,
    );
  }
}

function countBytes(state: FingerprintState, path: string, byteCount: number): void {
  state.byteCount += byteCount;
  if (state.byteCount > state.maxBytes) {
    throw new FilesystemFingerprintError(
      'FINGERPRINT_LIMIT_EXCEEDED',
      path,
      `Fingerprint byte limit exceeded (${state.maxBytes}).`,
    );
  }
}

function wrapIoError(path: string, caught: unknown): never {
  if (caught instanceof FilesystemFingerprintError) {
    throw caught;
  }
  if (isErrno(caught, 'EACCES') || isErrno(caught, 'EPERM')) {
    throw new FilesystemFingerprintError(
      'FINGERPRINT_PERMISSION_DENIED',
      path,
      `Permission denied while fingerprinting ${path}.`,
      {cause: caught},
    );
  }
  throw new FilesystemFingerprintError(
    'FINGERPRINT_IO_ERROR',
    path,
    `Unable to fingerprint ${path}.`,
    {cause: caught},
  );
}

async function fingerprintNode(
  path: string,
  state: FingerprintState,
  initialStats?: BigIntStats,
): Promise<FingerprintNodeKind> {
  let before = initialStats;
  if (!before) {
    try {
      before = await lstat(path, {bigint: true});
    } catch (caught) {
      if (isErrno(caught, 'ENOENT')) {
        throw new FilesystemFingerprintError(
          'FINGERPRINT_CHANGED_DURING_READ',
          path,
          `Directory entry disappeared while fingerprinting ${path}.`,
          {cause: caught},
        );
      }
      wrapIoError(path, caught);
    }
  }
  countEntry(state, path);
  const relativePath = normalizedRelativePath(state.rootPath, path);
  const kind = nodeKind(before);

  try {
    if (kind === 'file') {
      const size = Number(before.size);
      if (!Number.isSafeInteger(size)) {
        throw new FilesystemFingerprintError(
          'FINGERPRINT_LIMIT_EXCEEDED',
          path,
          'File size cannot be represented safely.',
        );
      }
      countBytes(state, path, size);
      const content = await readFile(path);
      const after = await lstat(path, {bigint: true});
      if (!sameStats(before, after) || content.byteLength !== size) {
        throw new FilesystemFingerprintError(
          'FINGERPRINT_CHANGED_DURING_READ',
          path,
          `File changed while fingerprinting ${path}.`,
        );
      }
      state.records.push(['file', relativePath, Number(before.mode & 0o111n), digest(content)]);
      return kind;
    }

    if (kind === 'symlink') {
      const linkTarget = await readlink(path);
      const after = await lstat(path, {bigint: true});
      if (!sameStats(before, after)) {
        throw new FilesystemFingerprintError(
          'FINGERPRINT_CHANGED_DURING_READ',
          path,
          `Symlink changed while fingerprinting ${path}.`,
        );
      }
      if (relativePath === '.') {
        state.rootLinkTarget = linkTarget;
      }
      state.records.push(['symlink', relativePath, linkTarget]);
      return kind;
    }

    if (kind === 'special') {
      if (state.rejectSpecialNodes) {
        throw new FilesystemFingerprintError(
          'FINGERPRINT_UNSUPPORTED_NODE',
          path,
          `Special filesystem node cannot be snapshotted safely: ${path}.`,
        );
      }
      const after = await lstat(path, {bigint: true});
      if (!sameStats(before, after)) {
        throw new FilesystemFingerprintError(
          'FINGERPRINT_CHANGED_DURING_READ',
          path,
          `Special node changed while fingerprinting ${path}.`,
        );
      }
      state.records.push(['special', relativePath, specialKind(before)]);
      return kind;
    }

    state.records.push(['directory', relativePath]);
    const names = await readdir(path);
    names.sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
    for (const name of names) {
      await fingerprintNode(join(path, name), state);
    }
    const after = await lstat(path, {bigint: true});
    if (!sameStats(before, after)) {
      throw new FilesystemFingerprintError(
        'FINGERPRINT_CHANGED_DURING_READ',
        path,
        `Directory changed while fingerprinting ${path}.`,
      );
    }
    return kind;
  } catch (caught) {
    wrapIoError(path, caught);
  }
}

export async function fingerprintFilesystemPath(
  path: string,
  options: FilesystemFingerprintOptions = {},
): Promise<FilesystemFingerprint> {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
    throw new RangeError('maxEntries must be a positive safe integer.');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError('maxBytes must be a non-negative safe integer.');
  }

  let rootStats: BigIntStats;
  try {
    rootStats = await lstat(path, {bigint: true});
  } catch (caught) {
    if (isErrno(caught, 'ENOENT')) {
      return {
        algorithm: 'sha256-tree-v1',
        nodeKind: 'missing',
        digest: digest(JSON.stringify([['missing', '.']])),
        entryCount: 0,
        byteCount: 0,
      };
    }
    wrapIoError(path, caught);
  }

  const state: FingerprintState = {
    rootPath: path,
    maxEntries,
    maxBytes,
    entryCount: 0,
    byteCount: 0,
    records: [],
    rejectSpecialNodes: options.rejectSpecialNodes ?? false,
  };
  const kind = await fingerprintNode(path, state, rootStats);
  return {
    algorithm: 'sha256-tree-v1',
    nodeKind: kind,
    digest: digest(JSON.stringify(state.records)),
    entryCount: state.entryCount,
    byteCount: state.byteCount,
    ...(kind === 'symlink' ? {linkTarget: state.rootLinkTarget} : {}),
  };
}
