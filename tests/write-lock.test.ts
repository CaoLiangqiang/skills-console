import {spawn, type ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {hostname, tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

import {afterEach, describe, expect, it} from 'vitest';

import {OperationError} from '../src/domain/operation-errors.js';
import {writeLockDirectory} from '../src/platform/data-paths.js';
import {
  acquireDataRootWriteLease,
  type DataRootWriteLease,
} from '../src/platform/write-lock.js';

const temporaryPaths: string[] = [];
const childProcesses = new Set<ChildProcess>();
const fixturePath = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/write-lock-worker.ts');

interface WorkerHandle {
  child: ChildProcess;
  closed: Promise<void>;
  readyPath: string;
}

afterEach(async () => {
  for (const child of childProcesses) {
    child.kill('SIGKILL');
  }
  childProcesses.clear();
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, {recursive: true, force: true})));
});

async function temporaryDataRoot(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'skills-console-write-lock-'));
  temporaryPaths.push(path);
  return path;
}

function worker(dataRoot: string, mode = 'hold', holdMs = 250): WorkerHandle {
  const readyPath = join(dataRoot, `worker-${randomUUID()}.json`);
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', fixturePath, dataRoot, mode, String(holdMs), readyPath],
    {stdio: 'ignore'},
  );
  const handle: WorkerHandle = {
    child,
    readyPath,
    closed: Promise.resolve(),
  };
  childProcesses.add(child);
  handle.closed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => {
      childProcesses.delete(child);
      if (code === 0 || child.signalCode) {
        resolve();
      } else {
        reject(new Error(`Worker exited with code ${code}.`));
      }
    });
  });
  return handle;
}

async function nextWorkerMessage(handle: WorkerHandle): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    try {
      return JSON.parse(await readFile(handle.readyPath, 'utf8')) as Record<string, unknown>;
    } catch {
      if (handle.child.exitCode !== null || handle.child.signalCode !== null) {
        throw new Error('Worker exited before reporting readiness.');
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  throw new Error('Timed out waiting for worker readiness.');
}

async function expectLockCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
    throw new Error(`Expected ${code}.`);
  } catch (caught) {
    expect(caught).toBeInstanceOf(OperationError);
    expect((caught as OperationError).code).toBe(code);
  }
}

function owner(operationId: string) {
  return {operationId, operationKind: 'test', cwd: process.cwd()};
}

function deferred(): {promise: Promise<void>; resolve: () => void} {
  let resolve = () => undefined;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return {promise, resolve};
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error('Timed out waiting for the expected test interleaving.');
}

async function rewriteOwner(
  dataRoot: string,
  mutate: (owner: Record<string, unknown>) => void,
): Promise<void> {
  const path = join(writeLockDirectory(dataRoot), 'owner.json');
  const persisted = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  mutate(persisted);
  await writeFile(path, `${JSON.stringify(persisted, null, 2)}\n`);
}

async function acquire(dataRoot: string, operationId: string): Promise<DataRootWriteLease> {
  return acquireDataRootWriteLease(dataRoot, owner(operationId), {
    heartbeatIntervalMs: 10,
    staleAfterMs: 20,
  });
}

describe('data root write lease', () => {
  it('allows only one writer and lets a waiter acquire immediately after release', async () => {
    const dataRoot = await temporaryDataRoot();
    const holder = worker(dataRoot, 'hold', 120);
    await nextWorkerMessage(holder);

    await expectLockCode(
      acquireDataRootWriteLease(dataRoot, owner('contender'), {
        heartbeatIntervalMs: 10,
        staleAfterMs: 10,
      }),
      'WRITE_LOCK_HELD',
    );

    const waiter = acquireDataRootWriteLease(dataRoot, owner('waiter'), {
      timeoutMs: 2_000,
      retryIntervalMs: 2,
      heartbeatIntervalMs: 10,
      staleAfterMs: 10,
    });
    await holder.closed;
    const lease = await waiter;
    expect(lease.owner.operationId).toBe('waiter');
    await lease.release();
  });

  it('keeps a waiting CLI process alive until its retry timer can acquire the lock', async () => {
    const dataRoot = await temporaryDataRoot();
    const holder = worker(dataRoot, 'hold', 100);
    await nextWorkerMessage(holder);
    const waiter = worker(dataRoot, 'wait', 1);

    await holder.closed;
    expect(await nextWorkerMessage(waiter)).toMatchObject({status: 'ready'});
    await waiter.closed;
  });

  it('never steals from a live owner solely because its heartbeat is old', async () => {
    const dataRoot = await temporaryDataRoot();
    const holder = worker(dataRoot, 'hold', 200);
    await nextWorkerMessage(holder);
    await new Promise((resolve) => setTimeout(resolve, 30));

    await expectLockCode(
      acquireDataRootWriteLease(dataRoot, owner('contender'), {staleAfterMs: 0}),
      'WRITE_LOCK_HELD',
    );
    await holder.closed;
  });

  it('never recovers an old heartbeat owned by another hostname', async () => {
    const dataRoot = await temporaryDataRoot();
    const holder = await acquireDataRootWriteLease(dataRoot, owner('remote-owner'), {
      heartbeatIntervalMs: 60_000,
    });
    await rewriteOwner(dataRoot, (persisted) => {
      persisted.hostname = `${hostname()}-remote`;
      persisted.pid = 2_147_483_647;
      delete persisted.processStartId;
      persisted.heartbeatAt = '2000-01-01T00:00:00.000Z';
    });

    await expectLockCode(
      acquireDataRootWriteLease(dataRoot, owner('local-contender'), {staleAfterMs: 0}),
      'WRITE_LOCK_HELD',
    );
    expect(
      JSON.parse(await readFile(join(writeLockDirectory(dataRoot), 'owner.json'), 'utf8')),
    ).toMatchObject({nonce: holder.nonce, operationId: 'remote-owner'});

    await rm(writeLockDirectory(dataRoot), {recursive: true, force: true});
    await holder.release();
  });

  it('fails closed when owner metadata is missing or corrupt', async () => {
    const dataRoot = await temporaryDataRoot();
    const lockDirectory = writeLockDirectory(dataRoot);
    await mkdir(lockDirectory);

    await expectLockCode(
      acquireDataRootWriteLease(dataRoot, owner('missing-owner'), {staleAfterMs: 0}),
      'WRITE_LOCK_CORRUPT',
    );
    await writeFile(join(lockDirectory, 'owner.json'), '{invalid json');
    await expectLockCode(
      acquireDataRootWriteLease(dataRoot, owner('invalid-owner'), {
        timeoutMs: 50,
        staleAfterMs: 0,
      }),
      'WRITE_LOCK_CORRUPT',
    );
  });

  it('does not recover a dead owner while child registration is pending', async () => {
    const dataRoot = await temporaryDataRoot();
    const holder = await acquireDataRootWriteLease(dataRoot, owner('pending-child'), {
      heartbeatIntervalMs: 60_000,
    });
    await holder.beginChildRegistration();
    await rewriteOwner(dataRoot, (persisted) => {
      persisted.pid = 2_147_483_647;
      delete persisted.processStartId;
      persisted.heartbeatAt = '2000-01-01T00:00:00.000Z';
    });

    await expectLockCode(
      acquireDataRootWriteLease(dataRoot, owner('pending-contender'), {staleAfterMs: 0}),
      'WRITE_LOCK_HELD',
    );

    await rm(writeLockDirectory(dataRoot), {recursive: true, force: true});
    await holder.release();
  });

  it('recovers a stale lock after its owner is killed', async () => {
    const dataRoot = await temporaryDataRoot();
    const holder = worker(dataRoot, 'hold', 60_000);
    await nextWorkerMessage(holder);
    holder.child.kill('SIGKILL');
    await holder.closed;

    const lease = await acquireDataRootWriteLease(dataRoot, owner('recovery'), {
      staleAfterMs: 0,
      heartbeatIntervalMs: 10,
    });
    expect(lease.owner.operationId).toBe('recovery');
    await lease.release();
  });

  it('rechecks the expected owner under the recovery gate before reclaiming', async () => {
    const dataRoot = await temporaryDataRoot();
    const seed = await acquireDataRootWriteLease(dataRoot, owner('stale-seed'), {
      heartbeatIntervalMs: 60_000,
    });
    await rewriteOwner(dataRoot, (persisted) => {
      persisted.pid = 2_147_483_647;
      delete persisted.processStartId;
      persisted.heartbeatAt = '2000-01-01T00:00:00.000Z';
    });

    const resumeFirst = deferred();
    const resumeSecond = deferred();
    let inspected = 0;
    const firstPromise = acquireDataRootWriteLease(dataRoot, owner('first-recovery'), {
      staleAfterMs: 0,
      heartbeatIntervalMs: 60_000,
      testingHooks: {
        afterStaleInspection: async () => {
          inspected += 1;
          await resumeFirst.promise;
        },
      },
    });
    const secondPromise = acquireDataRootWriteLease(dataRoot, owner('second-recovery'), {
      staleAfterMs: 0,
      heartbeatIntervalMs: 60_000,
      testingHooks: {
        afterStaleInspection: async () => {
          inspected += 1;
          await resumeSecond.promise;
        },
      },
    });
    await waitUntil(() => inspected === 2);

    resumeFirst.resolve();
    const first = await firstPromise;
    resumeSecond.resolve();
    await expectLockCode(secondPromise, 'WRITE_LOCK_HELD');

    const persisted = JSON.parse(
      await readFile(join(writeLockDirectory(dataRoot), 'owner.json'), 'utf8'),
    ) as {nonce: string};
    expect(persisted.nonce).toBe(first.nonce);

    await first.release();
    await seed.release();
  });

  it('does not steal a dead owner lock while a registered child remains alive', async () => {
    const dataRoot = await temporaryDataRoot();
    const holder = worker(dataRoot, 'orphan-child');
    const message = await nextWorkerMessage(holder);
    await holder.closed;
    const childPid = message.childPid as number;

    await expectLockCode(
      acquireDataRootWriteLease(dataRoot, owner('blocked-recovery'), {staleAfterMs: 0}),
      'WRITE_LOCK_HELD',
    );

    process.kill(childPid, 'SIGKILL');
    let lease: DataRootWriteLease | undefined;
    for (let attempt = 0; attempt < 50 && !lease; attempt += 1) {
      try {
        lease = await acquireDataRootWriteLease(dataRoot, owner('recovered-after-child'), {
          staleAfterMs: 0,
          heartbeatIntervalMs: 10,
        });
      } catch (caught) {
        if (!(caught instanceof OperationError) || caught.code !== 'WRITE_LOCK_HELD') {
          throw caught;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }
    expect(lease).toBeDefined();
    await lease!.release();
  });

  it('does not let a late release delete a replacement owner lock', async () => {
    const dataRoot = await temporaryDataRoot();
    const first = await acquire(dataRoot, 'first');
    const originalLock = writeLockDirectory(dataRoot);
    const displacedLock = `${originalLock}.displaced`;
    await rename(originalLock, displacedLock);
    const second = await acquire(dataRoot, 'second');

    await first.release();
    const persisted = JSON.parse(
      await readFile(join(originalLock, 'owner.json'), 'utf8'),
    ) as {nonce: string};
    expect(persisted.nonce).toBe(second.nonce);

    await second.release();
    await rm(displacedLock, {recursive: true, force: true});
  });

  it('serializes heartbeat and child registration writes during release', async () => {
    const dataRoot = await temporaryDataRoot();
    const lease = await acquireDataRootWriteLease(dataRoot, owner('queued-writes'), {
      heartbeatIntervalMs: 1,
      staleAfterMs: 50,
    });
    await Promise.all(
      Array.from({length: 20}, async (_, index) => {
        await lease.registerChildPid(100_000 + index);
        await lease.unregisterChildPid(100_000 + index);
      }),
    );
    await lease.release();
    await expect(stat(writeLockDirectory(dataRoot))).rejects.toThrow();
  });

  it('persists heartbeat failure on the lease instead of rejecting in the timer', async () => {
    const dataRoot = await temporaryDataRoot();
    const lease = await acquireDataRootWriteLease(dataRoot, owner('heartbeat-failure'), {
      heartbeatIntervalMs: 2,
      staleAfterMs: 20,
    });
    await rm(writeLockDirectory(dataRoot), {recursive: true, force: true});
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(() => lease.assertHealthy()).toThrow(OperationError);
    await lease.release();
  });
});
