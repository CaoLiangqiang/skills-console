import {access, stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join, normalize} from 'node:path';

import type {
  AgentHost,
  EnvironmentInfo,
  RootKind,
  Scope,
  SkillRoot,
} from '../../domain/types.js';
import {executableExists} from '../../platform/environment.js';

interface RootTemplate {
  path: string;
  kind?: RootKind;
  mutable?: boolean;
  maxDepth?: number;
  excludedDirectoryNames?: string[];
}

interface AgentDefinition {
  id: string;
  displayName: string;
  commands: string[];
  markerPaths: string[];
  userRoots: RootTemplate[];
  projectRoots: RootTemplate[];
}

interface RootCandidate extends RootTemplate {
  scope: Scope;
  agentId: string;
}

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

function definitions(environment: EnvironmentInfo): AgentDefinition[] {
  const home = environment.homeDir;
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
      markerPaths: [join(home, '.codex')],
      userRoots: [
        user('.codex/skills', {excludedDirectoryNames: ['.system']}),
        user('.codex/skills/.system', {
          kind: 'system',
          mutable: false,
          maxDepth: 3,
        }),
        user('.agents/skills', {kind: 'shared'}),
        user('.codex/plugins/cache', {
          kind: 'plugin-cache',
          mutable: false,
          maxDepth: 9,
        }),
      ],
      projectRoots: [local('.agents/skills', {kind: 'shared'}), local('.codex/skills')],
    },
    {
      id: 'claude-code',
      displayName: 'Claude Code',
      commands: ['claude'],
      markerPaths: [join(home, '.claude')],
      userRoots: [user('.claude/skills')],
      projectRoots: [local('.claude/skills')],
    },
    {
      id: 'gemini-cli',
      displayName: 'Gemini CLI',
      commands: ['gemini'],
      markerPaths: [join(home, '.gemini')],
      userRoots: [user('.gemini/skills')],
      projectRoots: [local('.agents/skills', {kind: 'shared'})],
    },
    {
      id: 'cursor',
      displayName: 'Cursor',
      commands: ['cursor'],
      markerPaths: [join(home, '.cursor')],
      userRoots: [user('.cursor/skills')],
      projectRoots: [local('.agents/skills', {kind: 'shared'})],
    },
    {
      id: 'github-copilot',
      displayName: 'GitHub Copilot',
      commands: ['github-copilot'],
      markerPaths: [join(home, '.copilot')],
      userRoots: [user('.copilot/skills')],
      projectRoots: [local('.agents/skills', {kind: 'shared'})],
    },
    {
      id: 'opencode',
      displayName: 'OpenCode',
      commands: ['opencode'],
      markerPaths: [join(home, '.config/opencode')],
      userRoots: [user('.config/opencode/skills')],
      projectRoots: [local('.agents/skills', {kind: 'shared'})],
    },
    {
      id: 'cline',
      displayName: 'Cline',
      commands: [],
      markerPaths: [join(home, '.cline')],
      userRoots: [user('.agents/skills', {kind: 'shared'})],
      projectRoots: [local('.agents/skills', {kind: 'shared'})],
    },
    {
      id: 'windsurf',
      displayName: 'Windsurf',
      commands: ['windsurf'],
      markerPaths: [join(home, '.codeium/windsurf')],
      userRoots: [user('.codeium/windsurf/skills')],
      projectRoots: [local('.windsurf/skills')],
    },
    {
      id: 'roo',
      displayName: 'Roo Code',
      commands: [],
      markerPaths: [join(home, '.roo')],
      userRoots: [user('.roo/skills')],
      projectRoots: [local('.roo/skills')],
    },
    {
      id: 'kiro-cli',
      displayName: 'Kiro CLI',
      commands: ['kiro-cli', 'kiro'],
      markerPaths: [join(home, '.kiro')],
      userRoots: [user('.kiro/skills')],
      projectRoots: [local('.kiro/skills')],
    },
    {
      id: 'continue',
      displayName: 'Continue',
      commands: [],
      markerPaths: [join(home, '.continue')],
      userRoots: [user('.continue/skills')],
      projectRoots: [local('.continue/skills')],
    },
    {
      id: 'goose',
      displayName: 'Goose',
      commands: ['goose'],
      markerPaths: [join(home, '.config/goose')],
      userRoots: [user('.config/goose/skills')],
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

export async function resolveAgentRegistry(environment: EnvironmentInfo): Promise<{
  agents: AgentHost[];
  roots: SkillRoot[];
}> {
  const resolvedAgents: Array<{
    definition: AgentDefinition;
    detected: boolean;
    reasons: string[];
  }> = [];

  for (const definition of definitions(environment)) {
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
