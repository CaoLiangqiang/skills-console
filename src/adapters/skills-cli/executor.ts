import {spawn} from 'node:child_process';
import type {Readable} from 'node:stream';

import type {
  CommandExecution,
  CommandOutput,
  SkillsCommandPlan,
} from './types.js';

export interface SpawnedProcess {
  pid?: number;
  stdout: Readable;
  stderr: Readable;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: 'error', listener: (error: Error) => void): this;
  once(
    event: 'close',
    listener: (exitCode: number | null, signal: NodeJS.Signals | null) => void,
  ): this;
}

export type SpawnProcess = (
  executable: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    shell: false;
    stdio: ['ignore', 'pipe', 'pipe'];
  },
) => SpawnedProcess;

const defaultSpawn: SpawnProcess = (executable, args, options) =>
  spawn(executable, args, options) as SpawnedProcess;

export async function executeSkillsCommand(
  plan: SkillsCommandPlan,
  options: {
    signal?: AbortSignal;
    onOutput?: (output: CommandOutput) => void;
    spawnProcess?: SpawnProcess;
    onProcessStartPending?: () => void | Promise<void>;
    onProcessStart?: (pid: number) => void | Promise<void>;
    onProcessStartAbort?: () => void | Promise<void>;
    onProcessClose?: (pid: number) => void | Promise<void>;
  } = {},
): Promise<CommandExecution> {
  const startedAt = Date.now();
  if (
    options.onProcessStartPending &&
    (!options.onProcessStart || !options.onProcessStartAbort || !options.onProcessClose)
  ) {
    throw new Error(
      'Pending child registration requires start, abort, and close lifecycle callbacks.',
    );
  }
  if (options.signal?.aborted) {
    throw options.signal.reason ?? new Error('Skills command execution was aborted.');
  }

  let registrationPending = false;
  if (options.onProcessStartPending) {
    await options.onProcessStartPending();
    registrationPending = true;
  }

  if (options.signal?.aborted) {
    if (registrationPending && options.onProcessStartAbort) {
      await options.onProcessStartAbort();
    }
    throw options.signal.reason ?? new Error('Skills command execution was aborted.');
  }

  let child: SpawnedProcess;
  try {
    child = (options.spawnProcess ?? defaultSpawn)(plan.executable, plan.args, {
      cwd: plan.cwd,
      env: {...process.env, ...plan.environment},
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (caught) {
    if (registrationPending && options.onProcessStartAbort) {
      await options.onProcessStartAbort();
    }
    throw caught;
  }
  const pid = child.pid;
  let registered = false;
  let stdout = '';
  let stderr = '';
  let processError: Error | undefined;
  let resolveClosed: (() => void) | undefined;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  const completion = new Promise<CommandExecution>((resolve, reject) => {
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      options.onOutput?.({stream: 'stdout', text: chunk});
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
      options.onOutput?.({stream: 'stderr', text: chunk});
    });

    const abort = () => {
      child.kill('SIGINT');
    };
    if (options.signal) {
      if (options.signal.aborted) {
        abort();
      } else {
        options.signal.addEventListener('abort', abort, {once: true});
      }
    }

    child.once('error', (error) => {
      options.signal?.removeEventListener('abort', abort);
      if (pid) {
        processError = error;
        child.kill('SIGINT');
      } else {
        resolveClosed?.();
        reject(error);
      }
    });
    child.once('close', (exitCode, signal) => {
      options.signal?.removeEventListener('abort', abort);
      resolveClosed?.();
      if (processError) {
        reject(processError);
        return;
      }
      resolve({
        exitCode: exitCode ?? 1,
        signal,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
      });
    });
  });

  try {
    if (pid && options.onProcessStart) {
      try {
        await options.onProcessStart(pid);
        registered = true;
        registrationPending = false;
      } catch (caught) {
        const settledCompletion = completion.catch(() => undefined);
        child.kill('SIGINT');
        await closed;
        await settledCompletion;
        if (registrationPending && options.onProcessStartAbort) {
          await options.onProcessStartAbort();
          registrationPending = false;
        }
        throw caught;
      }
    } else if (registrationPending && options.onProcessStartAbort) {
      await options.onProcessStartAbort();
      registrationPending = false;
    }
    return await completion;
  } finally {
    if (pid && registered && options.onProcessClose) {
      await options.onProcessClose(pid);
    }
  }
}
