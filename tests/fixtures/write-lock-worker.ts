import {spawn} from 'node:child_process';
import {writeFile} from 'node:fs/promises';

import {acquireDataRootWriteLease} from '../../src/platform/write-lock.js';

const [dataRoot, mode = 'hold', holdMsValue = '250', readyPath] = process.argv.slice(2);
if (!dataRoot || !readyPath) {
  throw new Error('write-lock-worker requires dataRoot and readyPath arguments.');
}

const holdMs = Number.parseInt(holdMsValue, 10);
const lease = await acquireDataRootWriteLease(
  dataRoot,
  {
    operationId: `worker-${process.pid}`,
    operationKind: mode,
    cwd: process.cwd(),
  },
  {
    heartbeatIntervalMs: 10,
    ...(mode === 'wait' ? {timeoutMs: 2_000, retryIntervalMs: 5} : {}),
  },
);

if (mode === 'orphan-child') {
  await lease.beginChildRegistration();
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
      detached: true,
      stdio: 'ignore',
    });
  } catch (caught) {
    await lease.abortChildRegistration();
    throw caught;
  }
  if (!child.pid) {
    await lease.abortChildRegistration();
    throw new Error('Unable to start the orphan child fixture.');
  }
  child.unref();
  await lease.registerChildPid(child.pid);
  await writeFile(
    readyPath,
    JSON.stringify({status: 'ready', pid: process.pid, childPid: child.pid}),
  );
  process.exit(0);
}

await writeFile(readyPath, JSON.stringify({status: 'ready', pid: process.pid}));
await new Promise((resolve) => setTimeout(resolve, holdMs));
await lease.release();
