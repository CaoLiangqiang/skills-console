import {randomUUID} from 'node:crypto';
import {
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import {hostname} from 'node:os';
import {join, resolve} from 'node:path';

import {OperationError} from '../domain/operation-errors.js';
import {SKILLS_CONSOLE_VERSION} from '../version.js';
import {writeLockDirectory} from './data-paths.js';

const OWNER_SCHEMA_VERSION = 2;
const DEFAULT_TIMEOUT_MS = 0;
const DEFAULT_RETRY_INTERVAL_MS = 100;
const DEFAULT_STALE_AFTER_MS = 30_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 5_000;
const RECOVERY_GATE_RELEASE_WAIT_MS = 1_000;

export interface WriteLockOwnerInput {
  operationId: string;
  operationKind: string;
  cwd: string;
}

export interface WriteLockOwner {
  schemaVersion: 2;
  nonce: string;
  pid: number;
  processStartId?: string;
  childRegistrationPending: boolean;
  childPids: number[];
  hostname: string;
  appVersion: string;
  operationId: string;
  operationKind: string;
  cwd: string;
  acquiredAt: string;
  heartbeatAt: string;
}

export interface AcquireWriteLockOptions {
  timeoutMs?: number;
  retryIntervalMs?: number;
  staleAfterMs?: number;
  heartbeatIntervalMs?: number;
  signal?: AbortSignal;
  now?: () => Date;
  /** @internal Test-only scheduling hook for deterministic stale-recovery interleavings. */
  testingHooks?: {
    afterStaleInspection?: (owner: Readonly<WriteLockOwner>) => void | Promise<void>;
  };
}

export interface DataRootWriteLease {
  readonly dataRoot: string;
  readonly nonce: string;
  readonly owner: WriteLockOwner;
  assertHealthy(): void;
  beginChildRegistration(): Promise<void>;
  registerChildPid(pid: number): Promise<void>;
  abortChildRegistration(): Promise<void>;
  unregisterChildPid(pid: number): Promise<void>;
  release(): Promise<void>;
}

interface LockInspection {
  owner?: WriteLockOwner;
  stale: boolean;
  corrupt: boolean;
  missing: boolean;
  reason: string;
}

interface RecoveryGate {
  directory: string;
  nonce: string;
}

function ownerPath(lockDirectory: string): string {
  return join(lockDirectory, 'owner.json');
}

function elapsedMs(isoTime: string, now: Date): number {
  const timestamp = Date.parse(isoTime);
  return Number.isFinite(timestamp) ? Math.max(0, now.getTime() - timestamp) : Number.POSITIVE_INFINITY;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolveDelay, rejectDelay) => {
    if (signal?.aborted) {
      rejectDelay(signal.reason ?? new Error('Write lock acquisition was aborted.'));
      return;
    }
    let timer: NodeJS.Timeout;
    const cleanup = () => signal?.removeEventListener('abort', abort);
    const finish = () => {
      cleanup();
      resolveDelay();
    };
    const abort = () => {
      clearTimeout(timer);
      cleanup();
      rejectDelay(signal?.reason ?? new Error('Write lock acquisition was aborted.'));
    };
    timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', abort, {once: true});
  });
}

function isErrno(caught: unknown, code: string): boolean {
  return caught instanceof Error && 'code' in caught && caught.code === code;
}

async function processStartId(pid: number): Promise<string | undefined> {
  if (process.platform !== 'linux') {
    return undefined;
  }
  try {
    const value = await readFile(`/proc/${pid}/stat`, 'utf8');
    const closingParenthesis = value.lastIndexOf(')');
    if (closingParenthesis < 0) {
      return undefined;
    }
    const fieldsFromState = value.slice(closingParenthesis + 1).trim().split(/\s+/);
    return fieldsFromState[19];
  } catch {
    return undefined;
  }
}

function pidIsAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (caught) {
    return isErrno(caught, 'EPERM');
  }
}

function parseOwner(value: unknown): WriteLockOwner | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const candidate = value as Record<string, unknown>;
  if (
    candidate.schemaVersion !== OWNER_SCHEMA_VERSION ||
    typeof candidate.nonce !== 'string' ||
    candidate.nonce.length === 0 ||
    !Number.isSafeInteger(candidate.pid) ||
    (candidate.pid as number) <= 0 ||
    typeof candidate.childRegistrationPending !== 'boolean' ||
    !Array.isArray(candidate.childPids) ||
    !candidate.childPids.every((pid) => Number.isSafeInteger(pid) && pid > 0) ||
    typeof candidate.hostname !== 'string' ||
    typeof candidate.appVersion !== 'string' ||
    typeof candidate.operationId !== 'string' ||
    typeof candidate.operationKind !== 'string' ||
    typeof candidate.cwd !== 'string' ||
    typeof candidate.acquiredAt !== 'string' ||
    !Number.isFinite(Date.parse(candidate.acquiredAt)) ||
    typeof candidate.heartbeatAt !== 'string' ||
    !Number.isFinite(Date.parse(candidate.heartbeatAt)) ||
    (candidate.processStartId !== undefined && typeof candidate.processStartId !== 'string')
  ) {
    return undefined;
  }
  return candidate as unknown as WriteLockOwner;
}

async function readOwner(lockDirectory: string): Promise<WriteLockOwner | undefined> {
  try {
    return parseOwner(JSON.parse(await readFile(ownerPath(lockDirectory), 'utf8')));
  } catch {
    return undefined;
  }
}

async function writeOwner(lockDirectory: string, owner: WriteLockOwner): Promise<void> {
  const finalPath = ownerPath(lockDirectory);
  const temporaryPath = `${finalPath}.${owner.nonce}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(owner, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  await rename(temporaryPath, finalPath);
}

async function inspectExistingLock(
  lockDirectory: string,
  staleAfterMs: number,
  now: Date,
): Promise<LockInspection> {
  const owner = await readOwner(lockDirectory);
  if (!owner) {
    try {
      await stat(lockDirectory);
    } catch (caught) {
      if (isErrno(caught, 'ENOENT')) {
        return {
          stale: false,
          corrupt: false,
          missing: true,
          reason: 'Lock directory disappeared while inspecting it.',
        };
      }
      return {
        stale: false,
        corrupt: true,
        missing: false,
        reason: 'Unable to inspect the lock directory.',
      };
    }
    return {
      stale: false,
      corrupt: true,
      missing: false,
      reason: 'Lock owner metadata is missing or invalid.',
    };
  }

  if (owner.hostname !== hostname()) {
    return {
      owner,
      stale: false,
      corrupt: false,
      missing: false,
      reason: 'The owner belongs to another host and cannot be checked directly.',
    };
  }

  if (owner.childRegistrationPending) {
    return {
      owner,
      stale: false,
      corrupt: false,
      missing: false,
      reason: 'The owner may have started a child process that is not registered yet.',
    };
  }

  const liveChildren = owner.childPids.filter(pidIsAlive);
  if (liveChildren.length > 0) {
    return {
      owner,
      stale: false,
      corrupt: false,
      missing: false,
      reason: 'A registered child process is still active.',
    };
  }

  if (pidIsAlive(owner.pid)) {
    const currentStartId = await processStartId(owner.pid);
    if (!owner.processStartId || !currentStartId || owner.processStartId === currentStartId) {
      return {
        owner,
        stale: false,
        corrupt: false,
        missing: false,
        reason: 'The owner process is still active.',
      };
    }
    return {
      owner,
      stale: elapsedMs(owner.heartbeatAt, now) >= staleAfterMs,
      corrupt: false,
      missing: false,
      reason: 'The recorded PID has been reused by another process.',
    };
  }
  return {
    owner,
    stale: elapsedMs(owner.heartbeatAt, now) >= staleAfterMs,
    corrupt: false,
    missing: false,
    reason: 'The owner process is no longer active.',
  };
}

function sameOwnerIdentity(left: WriteLockOwner, right: WriteLockOwner): boolean {
  return (
    left.nonce === right.nonce &&
    left.hostname === right.hostname &&
    left.pid === right.pid &&
    left.processStartId === right.processStartId &&
    left.acquiredAt === right.acquiredAt
  );
}

async function tryAcquireRecoveryGate(lockDirectory: string): Promise<RecoveryGate | undefined> {
  const directory = `${lockDirectory}.recovery`;
  const nonce = randomUUID();
  try {
    await mkdir(directory, {mode: 0o700});
  } catch (caught) {
    if (isErrno(caught, 'EEXIST')) {
      return undefined;
    }
    throw caught;
  }
  try {
    await writeFile(
      join(directory, 'owner.json'),
      `${JSON.stringify({nonce, pid: process.pid, hostname: hostname(), acquiredAt: new Date().toISOString()})}\n`,
      {
        encoding: 'utf8',
        mode: 0o600,
      },
    );
  } catch (caught) {
    await rm(directory, {recursive: true, force: true});
    throw caught;
  }
  return {directory, nonce};
}

async function acquireRecoveryGate(lockDirectory: string): Promise<RecoveryGate> {
  const startedAt = Date.now();
  while (true) {
    const gate = await tryAcquireRecoveryGate(lockDirectory);
    if (gate) {
      return gate;
    }
    if (Date.now() - startedAt >= RECOVERY_GATE_RELEASE_WAIT_MS) {
      throw new OperationError(
        'WRITE_LOCK_CORRUPT',
        'The write-lock recovery gate did not clear; refusing an unsafe release.',
        {details: {lockDirectory}},
      );
    }
    await delay(5);
  }
}

async function releaseRecoveryGate(gate: RecoveryGate): Promise<void> {
  let persistedNonce: string | undefined;
  try {
    const parsed = JSON.parse(await readFile(join(gate.directory, 'owner.json'), 'utf8')) as {
      nonce?: unknown;
    };
    persistedNonce = typeof parsed.nonce === 'string' ? parsed.nonce : undefined;
  } catch {
    return;
  }
  if (persistedNonce !== gate.nonce) {
    return;
  }
  const releasingDirectory = `${gate.directory}.releasing.${gate.nonce}`;
  try {
    await rename(gate.directory, releasingDirectory);
  } catch (caught) {
    if (isErrno(caught, 'ENOENT')) {
      return;
    }
    throw caught;
  }
  await rm(releasingDirectory, {recursive: true, force: true});
}

async function recoverStaleLock(
  lockDirectory: string,
  expectedOwner: WriteLockOwner,
  staleAfterMs: number,
  now: Date,
): Promise<'recovered' | 'changed' | 'busy'> {
  const gate = await tryAcquireRecoveryGate(lockDirectory);
  if (!gate) {
    return 'busy';
  }
  try {
    const persistedOwner = await readOwner(lockDirectory);
    if (!persistedOwner || !sameOwnerIdentity(persistedOwner, expectedOwner)) {
      return 'changed';
    }
    const inspection = await inspectExistingLock(lockDirectory, staleAfterMs, now);
    if (!inspection.owner || !inspection.stale || !sameOwnerIdentity(inspection.owner, expectedOwner)) {
      return 'changed';
    }

    const staleDirectory = `${lockDirectory}.stale.${expectedOwner.nonce}.${randomUUID()}`;
    try {
      await rename(lockDirectory, staleDirectory);
    } catch (caught) {
      if (isErrno(caught, 'ENOENT')) {
        return 'changed';
      }
      throw caught;
    }

    const displacedOwner = await readOwner(staleDirectory);
    if (!displacedOwner || !sameOwnerIdentity(displacedOwner, expectedOwner)) {
      try {
        await rename(staleDirectory, lockDirectory);
      } catch {
        // Preserve the displaced directory for manual recovery rather than deleting unknown state.
      }
      return 'changed';
    }
    await rm(staleDirectory, {recursive: true, force: true});
    return 'recovered';
  } finally {
    await releaseRecoveryGate(gate);
  }
}

class FileDataRootWriteLease implements DataRootWriteLease {
  readonly dataRoot: string;
  readonly nonce: string;
  readonly owner: WriteLockOwner;

  readonly #lockDirectory: string;
  readonly #heartbeatIntervalMs: number;
  readonly #now: () => Date;
  #heartbeat: NodeJS.Timeout | undefined;
  #released = false;
  #failure: OperationError | undefined;
  #writeQueue: Promise<void> = Promise.resolve();

  constructor(
    dataRoot: string,
    lockDirectory: string,
    owner: WriteLockOwner,
    heartbeatIntervalMs: number,
    now: () => Date,
  ) {
    this.dataRoot = dataRoot;
    this.nonce = owner.nonce;
    this.owner = owner;
    this.#lockDirectory = lockDirectory;
    this.#heartbeatIntervalMs = heartbeatIntervalMs;
    this.#now = now;
  }

  startHeartbeat(): void {
    this.#heartbeat = setInterval(() => {
      void this.#updateOwner(() => {
        this.owner.heartbeatAt = this.#now().toISOString();
      }).catch((caught: unknown) => {
        this.#rememberFailure(caught, 'Unable to refresh the data root write lease heartbeat.');
      });
    }, this.#heartbeatIntervalMs);
    this.#heartbeat.unref?.();
  }

  assertHealthy(): void {
    if (this.#failure) {
      throw this.#failure;
    }
    if (this.#released) {
      throw new OperationError(
        'WRITE_LEASE_MISMATCH',
        'The data root write lease has already been released.',
        {details: {dataRoot: this.dataRoot}},
      );
    }
  }

  async beginChildRegistration(): Promise<void> {
    await this.#updateOwner(() => {
      if (this.owner.childRegistrationPending) {
        throw new OperationError(
          'WRITE_LEASE_MISMATCH',
          'A child process registration is already pending for this write lease.',
          {details: {dataRoot: this.dataRoot}},
        );
      }
      this.owner.childRegistrationPending = true;
    });
  }

  async registerChildPid(pid: number): Promise<void> {
    if (!Number.isSafeInteger(pid) || pid <= 0) {
      return;
    }
    await this.#updateOwner(() => {
      if (!this.owner.childPids.includes(pid)) {
        this.owner.childPids.push(pid);
      }
      this.owner.childRegistrationPending = false;
    });
  }

  async abortChildRegistration(): Promise<void> {
    await this.#updateOwner(() => {
      this.owner.childRegistrationPending = false;
    });
  }

  async unregisterChildPid(pid: number): Promise<void> {
    await this.#updateOwner(() => {
      this.owner.childPids = this.owner.childPids.filter((value) => value !== pid);
    });
  }

  async #updateOwner(mutate: () => void): Promise<void> {
    this.assertHealthy();
    if (this.#released) {
      return;
    }
    const update = this.#writeQueue.then(async () => {
      if (this.#released) {
        return;
      }
      const persistedOwner = await readOwner(this.#lockDirectory);
      if (!persistedOwner || persistedOwner.nonce !== this.nonce) {
        throw new OperationError(
          'WRITE_LEASE_MISMATCH',
          'The data root write lease is no longer owned by this process.',
          {details: {dataRoot: this.dataRoot}},
        );
      }
      mutate();
      await writeOwner(this.#lockDirectory, this.owner);
    });
    this.#writeQueue = update.catch(() => undefined);
    try {
      await update;
    } catch (caught) {
      throw this.#rememberFailure(caught, 'Unable to persist the data root write lease.');
    }
  }

  #rememberFailure(caught: unknown, message: string): OperationError {
    const failure =
      caught instanceof OperationError
        ? caught
        : new OperationError('WRITE_LEASE_MISMATCH', message, {
            cause: caught,
            details: {dataRoot: this.dataRoot},
          });
    this.#failure ??= failure;
    return this.#failure;
  }

  async release(): Promise<void> {
    if (this.#released) {
      return;
    }
    if (this.#heartbeat) {
      clearInterval(this.#heartbeat);
      this.#heartbeat = undefined;
    }
    this.#released = true;
    await this.#writeQueue;
    const gate = await acquireRecoveryGate(this.#lockDirectory);
    try {
      const persistedOwner = await readOwner(this.#lockDirectory);
      if (!persistedOwner || persistedOwner.nonce !== this.nonce) {
        return;
      }
      const releasingDirectory = `${this.#lockDirectory}.releasing.${this.nonce}`;
      try {
        await rename(this.#lockDirectory, releasingDirectory);
      } catch (caught) {
        if (isErrno(caught, 'ENOENT')) {
          return;
        }
        throw caught;
      }
      const displacedOwner = await readOwner(releasingDirectory);
      if (!displacedOwner || displacedOwner.nonce !== this.nonce) {
        try {
          await rename(releasingDirectory, this.#lockDirectory);
        } catch {
          // Preserve unknown state instead of deleting a replacement owner.
        }
        return;
      }
      await rm(releasingDirectory, {recursive: true, force: true});
    } finally {
      await releaseRecoveryGate(gate);
    }
  }
}

export function assertDataRootWriteLease(
  lease: DataRootWriteLease,
  dataRoot: string,
): void {
  if (resolve(lease.dataRoot) !== resolve(dataRoot)) {
    throw new OperationError(
      'WRITE_LEASE_MISMATCH',
      'The provided write lease belongs to a different data root.',
      {details: {expectedDataRoot: resolve(dataRoot), actualDataRoot: resolve(lease.dataRoot)}},
    );
  }
  lease.assertHealthy();
}

export async function acquireDataRootWriteLease(
  dataRoot: string,
  ownerInput: WriteLockOwnerInput,
  options: AcquireWriteLockOptions = {},
): Promise<DataRootWriteLease> {
  const resolvedDataRoot = resolve(dataRoot);
  const lockDirectory = writeLockDirectory(resolvedDataRoot);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS;
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const now = options.now ?? (() => new Date());
  const startedAt = now().getTime();
  await mkdir(resolvedDataRoot, {recursive: true});

  while (true) {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? new Error('Write lock acquisition was aborted.');
    }
    const nonce = randomUUID();
    try {
      await mkdir(lockDirectory, {mode: 0o700});
      const acquiredAt = now().toISOString();
      const startId = await processStartId(process.pid);
      const owner: WriteLockOwner = {
        schemaVersion: OWNER_SCHEMA_VERSION,
        nonce,
        pid: process.pid,
        ...(startId ? {processStartId: startId} : {}),
        childRegistrationPending: false,
        childPids: [],
        hostname: hostname(),
        appVersion: SKILLS_CONSOLE_VERSION,
        operationId: ownerInput.operationId,
        operationKind: ownerInput.operationKind,
        cwd: ownerInput.cwd,
        acquiredAt,
        heartbeatAt: acquiredAt,
      };
      try {
        await writeOwner(lockDirectory, owner);
      } catch (caught) {
        await rm(lockDirectory, {recursive: true, force: true});
        throw caught;
      }
      const lease = new FileDataRootWriteLease(
        resolvedDataRoot,
        lockDirectory,
        owner,
        heartbeatIntervalMs,
        now,
      );
      lease.startHeartbeat();
      return lease;
    } catch (caught) {
      if (!isErrno(caught, 'EEXIST')) {
        throw caught;
      }
    }

    const inspectedAt = now();
    const inspection = await inspectExistingLock(lockDirectory, staleAfterMs, inspectedAt);
    if (inspection.missing) {
      continue;
    }
    if (inspection.corrupt) {
      throw new OperationError('WRITE_LOCK_CORRUPT', inspection.reason, {
        details: {dataRoot: resolvedDataRoot},
      });
    }
    if (inspection.stale && inspection.owner) {
      await options.testingHooks?.afterStaleInspection?.(structuredClone(inspection.owner));
      const recovery = await recoverStaleLock(
        lockDirectory,
        inspection.owner,
        staleAfterMs,
        now(),
      );
      if (recovery === 'recovered' || recovery === 'changed') {
        continue;
      }
    }

    const waitedMs = Math.max(0, now().getTime() - startedAt);
    if (waitedMs >= timeoutMs) {
      const code = timeoutMs === 0 ? 'WRITE_LOCK_HELD' : 'WRITE_LOCK_TIMEOUT';
      throw new OperationError(code, `Another Skills Console write operation is active. ${inspection.reason}`, {
        details: {
          dataRoot: resolvedDataRoot,
          waitedMs,
          ...(inspection.owner
            ? {
                ownerPid: inspection.owner.pid,
                ownerOperationId: inspection.owner.operationId,
                ownerOperationKind: inspection.owner.operationKind,
                acquiredAt: inspection.owner.acquiredAt,
              }
            : {}),
        },
      });
    }
    await delay(Math.min(retryIntervalMs, timeoutMs - waitedMs), options.signal);
  }
}

export async function withDataRootWriteLease<T>(
  dataRoot: string,
  owner: WriteLockOwnerInput,
  fn: (lease: DataRootWriteLease) => Promise<T>,
  options: AcquireWriteLockOptions = {},
): Promise<T> {
  const lease = await acquireDataRootWriteLease(dataRoot, owner, options);
  try {
    const result = await fn(lease);
    lease.assertHealthy();
    return result;
  } finally {
    await lease.release();
  }
}
