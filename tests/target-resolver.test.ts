import {join} from 'node:path';

import {describe, expect, it} from 'vitest';

import {
  agentDefinitions,
  SUPPORTED_AGENT_IDS,
} from '../src/adapters/filesystem/agent-registry.js';
import {
  buildInstallPlan,
  buildRemovePlan,
} from '../src/adapters/skills-cli/command-builder.js';
import {
  resolveInstallMutationFootprint,
  resolveInstallTargetRoot,
  resolveRemovalTargetPaths,
} from '../src/adapters/skills-cli/target-resolver.js';
import type {SkillsCliRuntime} from '../src/adapters/skills-cli/types.js';
import type {EnvironmentInfo, Scope} from '../src/domain/types.js';

const runtime: SkillsCliRuntime = {
  executable: '/fake/node',
  prefixArgs: ['/fake/skills.mjs'],
  displayPrefix: ['npx', 'skills@1.5.17'],
  environment: {},
  version: '1.5.17',
};
const environment: EnvironmentInfo = {
  cwd: '/work/project',
  projectRoot: '/work/project',
  homeDir: '/home/tester',
  platform: 'linux',
  release: 'test',
  isWsl: false,
  nodeVersion: 'v22.0.0',
};

const expectedTargets: Record<string, Record<Scope, string>> = {
  codex: {project: '.agents/skills', user: '.agents/skills'},
  'claude-code': {project: '.claude/skills', user: '.claude/skills'},
  'gemini-cli': {project: '.agents/skills', user: '.agents/skills'},
  cursor: {project: '.agents/skills', user: '.agents/skills'},
  'github-copilot': {project: '.agents/skills', user: '.agents/skills'},
  opencode: {project: '.agents/skills', user: '.agents/skills'},
  cline: {project: '.agents/skills', user: '.agents/skills'},
  windsurf: {project: '.windsurf/skills', user: '.codeium/windsurf/skills'},
  roo: {project: '.roo/skills', user: '.roo/skills'},
  'kiro-cli': {project: '.kiro/skills', user: '.kiro/skills'},
  continue: {project: '.continue/skills', user: '.continue/skills'},
  goose: {project: '.goose/skills', user: '.config/goose/skills'},
};

function install(
  agentIds: string[],
  scope: Scope,
  mode: 'symlink' | 'copy',
) {
  return buildInstallPlan(
    {
      source: 'owner/repo',
      skillNames: ['alpha-skill'],
      agentIds,
      scope,
      mode,
      cwd: environment.projectRoot,
    },
    runtime,
  );
}

function remove(agentIds: string[], scope: Scope) {
  return buildRemovePlan(
    {
      skillNames: ['alpha-skill'],
      agentIds,
      scope,
      cwd: environment.projectRoot,
    },
    runtime,
  );
}

describe('pinned skills CLI target resolver', () => {
  it('keeps the Profile allowlist aligned with the 12 target definitions', () => {
    const expectedAgentIds = Object.keys(expectedTargets);

    expect([...SUPPORTED_AGENT_IDS]).toEqual(expectedAgentIds);
    expect(agentDefinitions(environment).map((definition) => definition.id)).toEqual(
      expectedAgentIds,
    );
  });

  it('resolves explicit project and user targets even when Agents are undetected', () => {
    for (const [agentId, scopes] of Object.entries(expectedTargets)) {
      expect(resolveInstallTargetRoot(environment, agentId, 'project').path).toBe(
        join(environment.projectRoot, scopes.project),
      );
      expect(resolveInstallTargetRoot(environment, agentId, 'user').path).toBe(
        join(environment.homeDir, scopes.user),
      );
    }
  });

  it('models copy, symlink canonical, and shared universal footprints', () => {
    const copy = resolveInstallMutationFootprint(
      install(['codex', 'claude-code'], 'project', 'copy'),
      environment,
    );
    expect(copy.effectiveMode).toBe('copy');
    expect(copy.paths.map((item) => item.path)).toEqual([
      '/work/project/.agents/skills/alpha-skill',
      '/work/project/.claude/skills/alpha-skill',
    ]);

    const symlink = resolveInstallMutationFootprint(
      install(['codex', 'claude-code'], 'project', 'symlink'),
      environment,
    );
    expect(symlink.effectiveMode).toBe('symlink');
    expect(symlink.paths.map((item) => item.path)).toEqual([
      '/work/project/.agents/skills/alpha-skill',
      '/work/project/.claude/skills/alpha-skill',
    ]);

    const shared = resolveInstallMutationFootprint(
      install(['codex', 'gemini-cli'], 'project', 'symlink'),
      environment,
    );
    expect(shared.effectiveMode).toBe('copy');
    expect(shared.paths).toEqual([
      expect.objectContaining({
        path: '/work/project/.agents/skills/alpha-skill',
        agentIds: ['codex', 'gemini-cli'],
      }),
    ]);
  });

  it('uses upstream skillsDir keys when global targets differ', () => {
    const footprint = resolveInstallMutationFootprint(
      install(['codex', 'gemini-cli'], 'user', 'symlink'),
      environment,
    );

    expect(footprint.effectiveMode).toBe('copy');
    expect(footprint.paths.map((item) => item.path)).toEqual([
      '/home/tester/.agents/skills/alpha-skill',
    ]);
  });

  it('merges universal copy targets into the same physical global path', () => {
    const footprint = resolveInstallMutationFootprint(
      install(['codex', 'gemini-cli'], 'user', 'copy'),
      environment,
    );

    expect(footprint.paths).toEqual([
      expect.objectContaining({
        path: '/home/tester/.agents/skills/alpha-skill',
        agentIds: ['codex', 'gemini-cli'],
      }),
    ]);
  });

  it('normalizes a single-Agent symlink request to the upstream copy topology', () => {
    const footprint = resolveInstallMutationFootprint(
      install(['claude-code'], 'project', 'symlink'),
      environment,
    );

    expect(footprint.effectiveMode).toBe('copy');
    expect(footprint.paths.map((item) => item.path)).toEqual([
      '/work/project/.claude/skills/alpha-skill',
    ]);
  });

  it('uses child environment overrides for global targets', () => {
    const plan = install(
      ['codex', 'claude-code', 'opencode', 'goose'],
      'user',
      'copy',
    );
    plan.environment = {
      HOME: '/runtime/home',
      CODEX_HOME: '/runtime/codex',
      CLAUDE_CONFIG_DIR: '/runtime/claude',
      XDG_CONFIG_HOME: '/runtime/xdg',
    };

    const footprint = resolveInstallMutationFootprint(plan, environment);

    expect(footprint.paths.map((item) => item.path)).toEqual([
      '/runtime/claude/skills/alpha-skill',
      '/runtime/home/.agents/skills/alpha-skill',
      '/runtime/xdg/goose/skills/alpha-skill',
    ]);
  });

  it('keeps project targets independent of global environment overrides', () => {
    const plan = install(
      ['codex', 'claude-code', 'opencode', 'goose'],
      'project',
      'copy',
    );
    plan.environment = {
      HOME: '/runtime/home',
      CODEX_HOME: '/runtime/codex',
      CLAUDE_CONFIG_DIR: '/runtime/claude',
      XDG_CONFIG_HOME: '/runtime/xdg',
    };

    const footprint = resolveInstallMutationFootprint(plan, environment);

    expect(footprint.paths.map((item) => item.path)).toEqual([
      '/work/project/.agents/skills/alpha-skill',
      '/work/project/.claude/skills/alpha-skill',
      '/work/project/.goose/skills/alpha-skill',
    ]);
  });

  it('models project remove cleanup as canonical plus each distinct skillsDir', () => {
    const paths = resolveRemovalTargetPaths(
      remove(['codex', 'claude-code', 'opencode', 'goose'], 'project'),
      environment,
    );

    expect(paths.map((item) => item.path)).toEqual([
      '/work/project/.agents/skills/alpha-skill',
      '/work/project/.claude/skills/alpha-skill',
      '/work/project/.goose/skills/alpha-skill',
    ]);
  });

  it('includes every universal Agent legacy globalSkillsDir in remove cleanup', () => {
    const plan = remove(
      ['codex', 'gemini-cli', 'cursor', 'github-copilot', 'opencode'],
      'user',
    );
    plan.environment = {
      HOME: '/runtime/home',
      CODEX_HOME: '/runtime/codex',
      XDG_CONFIG_HOME: '/runtime/xdg',
    };

    const paths = resolveRemovalTargetPaths(plan, environment);

    expect(paths.map((item) => item.path)).toEqual([
      '/runtime/codex/skills/alpha-skill',
      '/runtime/home/.agents/skills/alpha-skill',
      '/runtime/home/.copilot/skills/alpha-skill',
      '/runtime/home/.cursor/skills/alpha-skill',
      '/runtime/home/.gemini/skills/alpha-skill',
      '/runtime/xdg/opencode/skills/alpha-skill',
    ]);
    expect(paths.find((item) => item.role === 'canonical')).toMatchObject({
      path: '/runtime/home/.agents/skills/alpha-skill',
      agentIds: [
        'codex',
        'cursor',
        'gemini-cli',
        'github-copilot',
        'opencode',
      ],
    });
  });

  it('includes canonical cleanup for non-universal global removes', () => {
    const plan = remove(['claude-code', 'goose'], 'user');
    plan.environment = {
      HOME: '/runtime/home',
      CLAUDE_CONFIG_DIR: '/runtime/claude',
      XDG_CONFIG_HOME: '/runtime/xdg',
    };

    expect(
      resolveRemovalTargetPaths(plan, environment).map((item) => item.path),
    ).toEqual([
      '/runtime/claude/skills/alpha-skill',
      '/runtime/home/.agents/skills/alpha-skill',
      '/runtime/xdg/goose/skills/alpha-skill',
    ]);
  });
});
