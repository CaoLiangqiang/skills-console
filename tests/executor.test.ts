import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';

import {describe, expect, it} from 'vitest';

import {
  executeSkillsCommand,
  type SpawnedProcess,
  type SpawnProcess,
} from '../src/adapters/skills-cli/executor.js';
import type {CommandOutput, SkillsCommandPlan} from '../src/adapters/skills-cli/types.js';

describe('executeSkillsCommand', () => {
  it('streams output and preserves argument boundaries', async () => {
    const plan: SkillsCommandPlan = {
      kind: 'preview',
      executable: process.execPath,
      args: [
        '-e',
        `process.stdout.write(JSON.stringify(process.argv.slice(1))); process.stderr.write('warning');`,
        'value with spaces',
        '$(not-executed)',
      ],
      cwd: process.cwd(),
      environment: {},
      displayCommand: 'fake',
      mutatesFilesystem: false,
      skillNames: [],
      agentIds: [],
      scope: undefined,
      source: undefined,
      requestedMode: undefined,
    };
    const events: CommandOutput[] = [];
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const processHandle = new EventEmitter() as unknown as SpawnedProcess;
    processHandle.stdout = stdout;
    processHandle.stderr = stderr;
    processHandle.kill = () => true;
    let receivedArgs: string[] = [];
    const spawnProcess: SpawnProcess = (_executable, args) => {
      receivedArgs = args;
      queueMicrotask(() => {
        stdout.end(JSON.stringify(args.slice(2)));
        stderr.end('warning');
        processHandle.emit('close', 0, null);
      });
      return processHandle;
    };

    const result = await executeSkillsCommand(plan, {
      onOutput: (output) => events.push(output),
      spawnProcess,
    });

    expect(result.exitCode).toBe(0);
    expect(receivedArgs.slice(-2)).toEqual(['value with spaces', '$(not-executed)']);
    expect(JSON.parse(result.stdout)).toEqual(['value with spaces', '$(not-executed)']);
    expect(result.stderr).toBe('warning');
    expect(events.map((event) => event.stream).sort()).toEqual(['stderr', 'stdout']);
  });

  it('registers and unregisters a real child process around execution', async () => {
    const plan: SkillsCommandPlan = {
      kind: 'preview',
      executable: process.execPath,
      args: ['-e', 'process.stdout.write("ok")'],
      cwd: process.cwd(),
      environment: {},
      displayCommand: 'node child',
      mutatesFilesystem: false,
      skillNames: [],
      agentIds: [],
      scope: undefined,
      source: undefined,
    };
    const lifecycle: string[] = [];

    const result = await executeSkillsCommand(plan, {
      onProcessStart: (pid) => lifecycle.push(`start:${pid}`),
      onProcessClose: (pid) => lifecycle.push(`close:${pid}`),
    });

    expect(result.exitCode).toBe(0);
    expect(lifecycle).toHaveLength(2);
    expect(lifecycle[0]).toMatch(/^start:\d+$/);
    expect(lifecycle[1]).toBe(lifecycle[0]!.replace('start:', 'close:'));
  });

  it('marks child registration pending before invoking spawn', async () => {
    const plan: SkillsCommandPlan = {
      kind: 'preview',
      executable: process.execPath,
      args: [],
      cwd: process.cwd(),
      environment: {},
      displayCommand: 'fake child',
      mutatesFilesystem: false,
      skillNames: [],
      agentIds: [],
      scope: undefined,
      source: undefined,
      requestedMode: undefined,
    };
    const events: string[] = [];
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const processHandle = new EventEmitter() as unknown as SpawnedProcess;
    processHandle.pid = 42_001;
    processHandle.stdout = stdout;
    processHandle.stderr = stderr;
    processHandle.kill = () => true;
    const spawnProcess: SpawnProcess = () => {
      events.push('spawn');
      queueMicrotask(() => processHandle.emit('close', 0, null));
      return processHandle;
    };

    await executeSkillsCommand(plan, {
      spawnProcess,
      onProcessStartPending: () => events.push('pending'),
      onProcessStart: () => events.push('registered'),
      onProcessStartAbort: () => events.push('registration-aborted'),
      onProcessClose: () => events.push('unregistered'),
    });

    expect(events).toEqual(['pending', 'spawn', 'registered', 'unregistered']);
  });

  it('kills and waits for close before aborting a failed child registration', async () => {
    const plan: SkillsCommandPlan = {
      kind: 'preview',
      executable: process.execPath,
      args: [],
      cwd: process.cwd(),
      environment: {},
      displayCommand: 'fake child',
      mutatesFilesystem: false,
      skillNames: [],
      agentIds: [],
      scope: undefined,
      source: undefined,
      requestedMode: undefined,
    };
    const events: string[] = [];
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const processHandle = new EventEmitter() as unknown as SpawnedProcess;
    processHandle.pid = 42_002;
    processHandle.stdout = stdout;
    processHandle.stderr = stderr;
    let closeChild = () => undefined;
    processHandle.kill = () => {
      events.push('kill');
      return true;
    };
    const spawnProcess: SpawnProcess = () => {
      events.push('spawn');
      closeChild = () => {
        events.push('close');
        processHandle.emit('close', null, 'SIGINT');
      };
      return processHandle;
    };
    let settled = false;

    const execution = executeSkillsCommand(plan, {
      spawnProcess,
      onProcessStartPending: () => events.push('pending'),
      onProcessStart: () => {
        events.push('register-failed');
        throw new Error('registration failed');
      },
      onProcessStartAbort: () => events.push('registration-aborted'),
      onProcessClose: () => events.push('unregistered'),
    }).finally(() => {
      settled = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual(['pending', 'spawn', 'register-failed', 'kill']);
    expect(settled).toBe(false);

    closeChild();
    await expect(execution).rejects.toThrow('registration failed');
    expect(events).toEqual([
      'pending',
      'spawn',
      'register-failed',
      'kill',
      'close',
      'registration-aborted',
    ]);
  });
});
