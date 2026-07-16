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
});
