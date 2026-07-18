import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';

import type {
  InstallRequest,
  RemoveRequest,
  SkillsCliRuntime,
  SkillsCommandPlan,
  UpdateRequest,
} from './types.js';
import {redactSensitiveText} from '../../platform/redaction.js';

export const TESTED_SKILLS_VERSION = '1.5.17';

const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const AGENT_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function quoteForDisplay(value: string): string {
  const redacted = redactSensitiveText(value);
  return /^[a-zA-Z0-9_./:@%+=,-]+$/.test(redacted)
    ? redacted
    : `'${redacted.replaceAll("'", `'\\''`)}'`;
}

function commandDisplay(prefix: string[], args: string[]): string {
  return [...prefix, ...args].map(quoteForDisplay).join(' ');
}

function assertSource(source: string): void {
  if (!source.trim()) {
    throw new Error('A skill source is required.');
  }
  if (/[\u0000-\u001f\u007f]/.test(source)) {
    throw new Error('Skill source contains control characters.');
  }
}

function assertSkillNames(skillNames: string[]): void {
  if (skillNames.length === 0) {
    throw new Error('Select at least one skill.');
  }
  for (const skillName of skillNames) {
    if (!SKILL_NAME_PATTERN.test(skillName)) {
      throw new Error(`Invalid skill name: ${skillName}`);
    }
  }
}

function assertAgentIds(agentIds: string[]): void {
  if (agentIds.length === 0) {
    throw new Error('Select at least one target agent.');
  }
  for (const agentId of agentIds) {
    if (!AGENT_ID_PATTERN.test(agentId)) {
      throw new Error(`Invalid agent id: ${agentId}`);
    }
  }
}

function createPlan(
  runtime: SkillsCliRuntime,
  input: {
    kind: SkillsCommandPlan['kind'];
    commandArgs: string[];
    cwd: string;
    mutatesFilesystem: boolean;
    skillNames?: string[];
    agentIds?: string[];
    scope?: SkillsCommandPlan['scope'];
    source?: string;
    requestedMode?: SkillsCommandPlan['requestedMode'];
  },
): SkillsCommandPlan {
  return {
    kind: input.kind,
    executable: runtime.executable,
    args: [...runtime.prefixArgs, ...input.commandArgs],
    cwd: input.cwd,
    environment: runtime.environment,
    displayCommand: commandDisplay(runtime.displayPrefix, input.commandArgs),
    mutatesFilesystem: input.mutatesFilesystem,
    skillNames: input.skillNames ?? [],
    agentIds: input.agentIds ?? [],
    scope: input.scope,
    source: input.source,
    requestedMode: input.requestedMode,
  };
}

export function bundledSkillsRuntime(): SkillsCliRuntime {
  const require = createRequire(import.meta.url);
  const packageJsonPath = require.resolve('skills/package.json');
  const cliPath = join(dirname(packageJsonPath), 'bin', 'cli.mjs');

  return {
    executable: process.execPath,
    prefixArgs: [cliPath],
    displayPrefix: ['npx', `skills@${TESTED_SKILLS_VERSION}`],
    environment: {
      DISABLE_TELEMETRY: '1',
      DO_NOT_TRACK: '1',
    },
    version: TESTED_SKILLS_VERSION,
  };
}

export function buildSourcePreviewPlan(
  source: string,
  cwd: string,
  runtime = bundledSkillsRuntime(),
): SkillsCommandPlan {
  assertSource(source);
  const normalizedSource = source.trim();
  return createPlan(runtime, {
    kind: 'preview',
    commandArgs: ['add', normalizedSource, '--list'],
    cwd,
    mutatesFilesystem: false,
    source: normalizedSource,
  });
}

export function buildInstallPlan(
  request: InstallRequest,
  runtime = bundledSkillsRuntime(),
): SkillsCommandPlan {
  assertSource(request.source);
  assertSkillNames(request.skillNames);
  assertAgentIds(request.agentIds);
  const commandArgs = ['add', request.source.trim()];

  for (const skillName of request.skillNames) {
    commandArgs.push('--skill', skillName);
  }
  commandArgs.push('--agent', ...request.agentIds);
  if (request.scope === 'user') {
    commandArgs.push('--global');
  }
  if (request.mode === 'copy') {
    commandArgs.push('--copy');
  }
  commandArgs.push('--yes');

  return createPlan(runtime, {
    kind: 'install',
    commandArgs,
    cwd: request.cwd,
    mutatesFilesystem: true,
    skillNames: request.skillNames,
    agentIds: request.agentIds,
    scope: request.scope,
    source: request.source.trim(),
    requestedMode: request.mode,
  });
}

export function buildUpdatePlan(
  request: UpdateRequest,
  runtime = bundledSkillsRuntime(),
): SkillsCommandPlan {
  assertSource(request.source);
  assertSkillNames(request.skillNames);
  assertAgentIds(request.agentIds);
  const commandArgs = ['add', request.source.trim()];
  for (const skillName of request.skillNames) {
    commandArgs.push('--skill', skillName);
  }
  commandArgs.push('--agent', ...request.agentIds);
  if (request.scope === 'user') {
    commandArgs.push('--global');
  }
  if (request.mode === 'copy') {
    commandArgs.push('--copy');
  }
  commandArgs.push('--yes');

  return createPlan(runtime, {
    kind: 'update',
    commandArgs,
    cwd: request.cwd,
    mutatesFilesystem: true,
    skillNames: request.skillNames,
    agentIds: request.agentIds,
    scope: request.scope,
    source: request.source.trim(),
    requestedMode: request.mode,
  });
}

export function buildRemovePlan(
  request: RemoveRequest,
  runtime = bundledSkillsRuntime(),
): SkillsCommandPlan {
  assertSkillNames(request.skillNames);
  assertAgentIds(request.agentIds);
  const commandArgs = ['remove', ...request.skillNames, '--agent', ...request.agentIds];
  if (request.scope === 'user') {
    commandArgs.push('--global');
  }
  commandArgs.push('--yes');

  return createPlan(runtime, {
    kind: 'remove',
    commandArgs,
    cwd: request.cwd,
    mutatesFilesystem: true,
    skillNames: request.skillNames,
    agentIds: request.agentIds,
    scope: request.scope,
  });
}
