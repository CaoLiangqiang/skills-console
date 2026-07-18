import {describe, expect, it} from 'vitest';

import {resolveUpdateConfiguration} from '../src/application/update-planning.js';
import type {
  EnvironmentInfo,
  SkillInstallation,
} from '../src/domain/types.js';

const environment: EnvironmentInfo = {
  cwd: '/project',
  projectRoot: '/project',
  homeDir: '/home/test',
  platform: 'linux',
  release: '',
  isWsl: false,
  nodeVersion: process.version,
};

function installation(
  agentId: string,
  path: string,
  options: {
    source?: string;
    linkKind?: 'directory' | 'symlink';
    realPath?: string;
  } = {},
): SkillInstallation {
  return {
    id: `${agentId}:${path}`,
    skillName: 'alpha-skill',
    directoryName: 'alpha-skill',
    description: 'Fixture',
    manifestPath: `${path}/SKILL.md`,
    path,
    realPath: options.realPath ?? path,
    scope: 'project',
    rootKind: agentId === 'codex' ? 'shared' : 'agent',
    agentIds: [agentId],
    linkKind: options.linkKind ?? 'directory',
    mutable: true,
    source: options.source,
    modifiedAtMs: 0,
    isEffective: true,
    diagnostics: [],
  };
}

describe('controlled update planning', () => {
  it('replays the proven source, Agent set, and shared symlink topology', () => {
    const canonical = '/project/.agents/skills/alpha-skill';
    const result = resolveUpdateConfiguration(
      'alpha-skill',
      'project',
      [
        installation('codex', canonical, {source: 'owner/repo'}),
        installation('claude-code', '/project/.claude/skills/alpha-skill', {
          source: 'https://github.com/owner/repo.git',
          linkKind: 'symlink',
          realPath: canonical,
        }),
      ],
      environment,
    );

    expect(result).toEqual({
      source: 'https://github.com/owner/repo.git',
      agentIds: ['claude-code', 'codex'],
      mode: 'symlink',
    });
  });

  it('fails closed when source provenance is unavailable', () => {
    expect(() =>
      resolveUpdateConfiguration(
        'alpha-skill',
        'project',
        [installation('codex', '/project/.agents/skills/alpha-skill')],
        environment,
      ),
    ).toThrow(/source is unknown/i);
  });

  it('fails closed when installations point at different source identities', () => {
    expect(() =>
      resolveUpdateConfiguration(
        'alpha-skill',
        'project',
        [
          installation('codex', '/project/.agents/skills/alpha-skill', {
            source: 'owner/one',
          }),
          installation('claude-code', '/project/.claude/skills/alpha-skill', {
            source: 'owner/two',
          }),
        ],
        environment,
      ),
    ).toThrow(/conflicting sources/i);
  });

  it('fails closed when a mixed physical topology cannot be replayed by one update', () => {
    const canonical = '/project/.agents/skills/alpha-skill';
    expect(() =>
      resolveUpdateConfiguration(
        'alpha-skill',
        'project',
        [
          installation('codex', canonical, {source: 'owner/repo'}),
          installation('claude-code', '/project/.claude/skills/alpha-skill', {
            source: 'owner/repo',
            linkKind: 'symlink',
            realPath: canonical,
          }),
          installation('windsurf', '/project/.windsurf/skills/alpha-skill', {
            source: 'owner/repo',
          }),
        ],
        environment,
      ),
    ).toThrow(/cannot be reproduced/i);
  });
});
