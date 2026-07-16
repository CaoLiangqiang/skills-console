import {spawn} from 'node:child_process';
import type {Readable} from 'node:stream';

import type {
  CommandExecution,
  CommandOutput,
  SkillsCommandPlan,
} from './types.js';

export interface SpawnedProcess {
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

export function executeSkillsCommand(
  plan: SkillsCommandPlan,
  options: {
    signal?: AbortSignal;
    onOutput?: (output: CommandOutput) => void;
    spawnProcess?: SpawnProcess;
  } = {},
): Promise<CommandExecution> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const child = (options.spawnProcess ?? defaultSpawn)(plan.executable, plan.args, {
      cwd: plan.cwd,
      env: {...process.env, ...plan.environment},
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';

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
      reject(error);
    });
    child.once('close', (exitCode, signal) => {
      options.signal?.removeEventListener('abort', abort);
      resolve({
        exitCode: exitCode ?? 1,
        signal,
        stdout,
        stderr,
        durationMs: Date.now() - startedAt,
      });
    });
  });
}
