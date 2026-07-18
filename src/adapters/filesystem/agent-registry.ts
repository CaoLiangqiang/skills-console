import {access, stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join, normalize, resolve} from 'node:path';

import type {
  AgentHost,
  EnvironmentInfo,
  RootKind,
  Scope,
  SkillRoot,
} from '../../domain/types.js';
import {executableExists} from '../../platform/environment.js';

export interface RootTemplate {
  path: string;
  kind?: RootKind;
  mutable?: boolean;
  maxDepth?: number;
  excludedDirectoryNames?: string[];
}

export interface AgentDefinition {
  id: string;
  displayName: string;
  commands: string[];
  markerPaths: string[];
  skillsDirKey: string;
  installTargets: Record<Scope, RootTemplate>;
  userRoots: RootTemplate[];
  projectRoots: RootTemplate[];
}

interface RootCandidate extends RootTemplate {
  scope: Scope;
  agentId: string;
}

export const SUPPORTED_AGENT_IDS = [
  'codex',
  'claude-code',
  'gemini-cli',
  'cursor',
  'github-copilot',
  'opencode',
  'cline',
  'windsurf',
  'roo',
  'kiro-cli',
  'continue',
  'goose',
] as const;

async function pathState(path: string): Promise<{
  exists: boolean;
  readable: boolean;
  writable: boolean;
}> {
  try {
    await stat(path);
  } catch {
    return {exists: false, readable: false, writable: false};
  }

  let readable = false;
  let writable = false;

  try {
    await access(path, constants.R_OK);
    readable = true;
  } catch {
    // Represent access failures in the returned state.
  }

  try {
    await access(path, constants.W_OK);
    writable = true;
  } catch {
    // Represent access failures in the returned state.
  }

  return {exists: true, readable, writable};
}

export function agentDefinitions(
  environment: EnvironmentInfo,
  runtimeEnvironment: NodeJS.ProcessEnv = {},
): AgentDefinition[] {
  const runtimePath = (name: string, fallback: string): string => {
    const value = runtimeEnvironment[name]?.trim();
    return resolve(environment.cwd, value || fallback);
  };
  const home = runtimePath('HOME', environment.homeDir);
  const configHome = runtimePath('XDG_CONFIG_HOME', join(home, '.config'));
  const codexHome = runtimePath('CODEX_HOME', join(home, '.codex'));
  const claudeHome = runtimePath('CLAUDE_CONFIG_DIR', join(home, '.claude'));
  const project = environment.projectRoot;
  const user = (path: string, options: Omit<RootTemplate, 'path'> = {}): RootTemplate => ({
    path: join(home, path),
    ...options,
  });
  const local = (path: string, options: Omit<RootTemplate, 'path'> = {}): RootTemplate => ({
    path: join(project, path),
    ...options,
  });

  return [
    {
      id: 'codex',
      displayName: 'OpenAI Codex',
      commands: ['codex'],
      markerPaths: [codexHome],
      skillsDirKey: '.agents/skills',
      installTargets: {
        user: user('.agents/skills', {kind: 'shared'}),
        project: local('.agents/skills', {kind: 'shared'}),
      },
      userRoots: [
        {
          path: join(codexHome, 'skills'),
          excludedDirectoryNames: ['.system'],
        },
        {
          path: join(codexHome, 'skills/.system'),
          kind: 'system',
          mutable: false,
          maxDepth: 3,
        },
        user('.agents/skills', {kind: 'shared'}),
        {
          path: join(codexHome, 'plugins/cache'),
          kind: 'plugin-cache',
          mutable: false,
          maxDepth: 9,
        },
      ],
      projectRoots: [local('.agents/skills', {kind: 'shared'}), local('.codex/skills')],
    },
    {
      id: 'claude-code',
      displayName: 'Claude Code',
      commands: ['claude'],
      markerPaths: [claudeHome],
      skillsDirKey: '.claude/skills',
      installTargets: {
        user: {path: join(claudeHome, 'skills')},
        project: local('.claude/skills'),
      },
      userRoots: [{path: join(claudeHome, 'skills')}],
      projectRoots: [local('.claude/skills')],
    },
    {
      id: 'gemini-cli',
      displayName: 'Gemini CLI',
      commands: ['gemini'],
      markerPaths: [join(home, '.gemini')],
      skillsDirKey: '.agents/skills',
      installTargets: {
        user: user('.agents/skills', {kind: 'shared'}),
        project: local('.agents/skills', {kind: 'shared'}),
      },
      userRoots: [
        user('.gemini/skills'),
        user('.agents/skills', {kind: 'shared'}),
      ],
      projectRoots: [local('.agents/skills', {kind: 'shared'})],
    },
    {
      id: 'cursor',
      displayName: 'Cursor',
      commands: ['cursor'],
      markerPaths: [join(home, '.cursor')],
      skillsDirKey: '.agents/skills',
      installTargets: {
        user: user('.agents/skills', {kind: 'shared'}),
        project: local('.agents/skills', {kind: 'shared'}),
      },
      userRoots: [
        user('.cursor/skills'),
        user('.agents/skills', {kind: 'shared'}),
      ],
      projectRoots: [local('.agents/skills', {kind: 'shared'})],
    },
    {
      id: 'github-copilot',
      displayName: 'GitHub Copilot',
      commands: ['github-copilot'],
      markerPaths: [join(home, '.copilot')],
      skillsDirKey: '.agents/skills',
      installTargets: {
        user: user('.agents/skills', {kind: 'shared'}),
        project: local('.agents/skills', {kind: 'shared'}),
      },
      userRoots: [
        user('.copilot/skills'),
        user('.agents/skills', {kind: 'shared'}),
      ],
      projectRoots: [local('.agents/skills', {kind: 'shared'})],
    },
    {
      id: 'opencode',
      displayName: 'OpenCode',
      commands: ['opencode'],
      markerPaths: [join(configHome, 'opencode')],
      skillsDirKey: '.agents/skills',
      installTargets: {
        user: user('.agents/skills', {kind: 'shared'}),
        project: local('.agents/skills', {kind: 'shared'}),
      },
      userRoots: [
        {path: join(configHome, 'opencode/skills')},
        user('.agents/skills', {kind: 'shared'}),
      ],
      projectRoots: [local('.agents/skills', {kind: 'shared'})],
    },
    {
      id: 'cline',
      displayName: 'Cline',
      commands: [],
      markerPaths: [join(home, '.cline')],
      skillsDirKey: '.agents/skills',
      installTargets: {
        user: user('.agents/skills', {kind: 'shared'}),
        project: local('.agents/skills', {kind: 'shared'}),
      },
      userRoots: [user('.agents/skills', {kind: 'shared'})],
      projectRoots: [local('.agents/skills', {kind: 'shared'})],
    },
    {
      id: 'windsurf',
      displayName: 'Windsurf',
      commands: ['windsurf'],
      markerPaths: [join(home, '.codeium/windsurf')],
      skillsDirKey: '.windsurf/skills',
      installTargets: {
        user: user('.codeium/windsurf/skills'),
        project: local('.windsurf/skills'),
      },
      userRoots: [user('.codeium/windsurf/skills')],
      projectRoots: [local('.windsurf/skills')],
    },
    {
      id: 'roo',
      displayName: 'Roo Code',
      commands: [],
      markerPaths: [join(home, '.roo')],
      skillsDirKey: '.roo/skills',
      installTargets: {
        user: user('.roo/skills'),
        project: local('.roo/skills'),
      },
      userRoots: [user('.roo/skills')],
      projectRoots: [local('.roo/skills')],
    },
    {
      id: 'kiro-cli',
      displayName: 'Kiro CLI',
      commands: ['kiro-cli', 'kiro'],
      markerPaths: [join(home, '.kiro')],
      skillsDirKey: '.kiro/skills',
      installTargets: {
        user: user('.kiro/skills'),
        project: local('.kiro/skills'),
      },
      userRoots: [user('.kiro/skills')],
      projectRoots: [local('.kiro/skills')],
    },
    {
      id: 'continue',
      displayName: 'Continue',
      commands: [],
      markerPaths: [join(home, '.continue')],
      skillsDirKey: '.continue/skills',
      installTargets: {
        user: user('.continue/skills'),
        project: local('.continue/skills'),
      },
      userRoots: [user('.continue/skills')],
      projectRoots: [local('.continue/skills')],
    },
    {
      id: 'goose',
      displayName: 'Goose',
      commands: ['goose'],
      markerPaths: [join(configHome, 'goose')],
      skillsDirKey: '.goose/skills',
      installTargets: {
        user: {path: join(configHome, 'goose/skills')},
        project: local('.goose/skills'),
      },
      userRoots: [{path: join(configHome, 'goose/skills')}],
      projectRoots: [local('.goose/skills')],
    },
  ];
}

async function markerExists(paths: string[]): Promise<string[]> {
  const matches: string[] = [];

  for (const path of paths) {
    if ((await pathState(path)).exists) {
      matches.push(`config:${path}`);
    }
  }

  return matches;
}

async function commandMatches(commands: string[]): Promise<string[]> {
  const matches: string[] = [];

  for (const command of commands) {
    if (await executableExists(command)) {
      matches.push(`command:${command}`);
    }
  }

  return matches;
}

function rootKey(candidate: RootCandidate): string {
  return `${candidate.scope}:${normalize(candidate.path)}`;
}

export async function resolveAgentRegistry(
  environment: EnvironmentInfo,
  runtimeEnvironment: NodeJS.ProcessEnv = {},
): Promise<{
  agents: AgentHost[];
  roots: SkillRoot[];
}> {
  const resolvedAgents: Array<{
    definition: AgentDefinition;
    detected: boolean;
    reasons: string[];
  }> = [];

  for (const definition of agentDefinitions(environment, runtimeEnvironment)) {
    const reasons = [
      ...(await markerExists(definition.markerPaths)),
      ...(await commandMatches(definition.commands)),
    ];
    const ownRootExists = await Promise.all(
      [...definition.userRoots, ...definition.projectRoots]
        .filter((root) => root.kind !== 'shared')
        .map(async (root) => (await pathState(root.path)).exists),
    );

    resolvedAgents.push({
      definition,
      detected: reasons.length > 0 || ownRootExists.some(Boolean),
      reasons,
    });
  }

  const candidates: RootCandidate[] = [];
  for (const agent of resolvedAgents.filter((item) => item.detected)) {
    candidates.push(
      ...agent.definition.userRoots.map((root) => ({
        ...root,
        scope: 'user' as const,
        agentId: agent.definition.id,
      })),
      ...agent.definition.projectRoots.map((root) => ({
        ...root,
        scope: 'project' as const,
        agentId: agent.definition.id,
      })),
    );
  }

  const grouped = new Map<string, RootCandidate[]>();
  for (const candidate of candidates) {
    const key = rootKey(candidate);
    grouped.set(key, [...(grouped.get(key) ?? []), candidate]);
  }

  const roots: SkillRoot[] = [];
  for (const [id, group] of grouped) {
    const first = group[0];
    if (!first) {
      continue;
    }

    const state = await pathState(first.path);
    roots.push({
      id,
      path: first.path,
      scope: first.scope,
      kind: first.kind ?? 'agent',
      agentIds: [...new Set(group.map((item) => item.agentId))].sort(),
      ...state,
      mutable: first.mutable ?? true,
      maxDepth: first.maxDepth ?? 5,
      excludedDirectoryNames: first.excludedDirectoryNames ?? [],
    });
  }

  roots.sort((a, b) => a.path.localeCompare(b.path));

  const agents: AgentHost[] = resolvedAgents.map(({definition, detected, reasons}) => ({
    id: definition.id,
    displayName: definition.displayName,
    detected,
    detectionReasons: reasons,
    roots: roots.filter((root) => root.agentIds.includes(definition.id)),
  }));

  return {agents, roots};
}
