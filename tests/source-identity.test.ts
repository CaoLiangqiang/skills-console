import {describe, expect, it} from 'vitest';

import {
  normalizeSkillSource,
  skillSourcesEqual,
} from '../src/application/source-identity.js';

const linux = {cwd: '/Work/Project', platform: 'linux' as const};

describe('Skill source identity', () => {
  it('normalizes GitHub shorthand, HTTPS, SSH, refs, and tree URLs to one repository', () => {
    const variants = [
      'Owner/Repo',
      'github:Owner/Repo',
      'https://github.com/Owner/Repo.git/',
      'git@github.com:Owner/Repo.git',
      'ssh://git@github.com/Owner/Repo.git',
      'https://github.com/Owner/Repo/tree/main/skills/example',
      'Owner/Repo@main',
    ];

    expect(new Set(variants.map((source) => normalizeSkillSource(source, linux)))).toEqual(
      new Set(['remote:github.com/owner/repo']),
    );
  });

  it('resolves relative local paths without folding case on case-sensitive systems', () => {
    expect(normalizeSkillSource('./Skills', linux)).toBe('local:/Work/Project/Skills');
    expect(skillSourcesEqual('./Skills', '/Work/Project/Skills', linux)).toBe(true);
    expect(skillSourcesEqual('./Skills', './skills', linux)).toBe(false);
  });

  it('folds local path case only for Windows identities', () => {
    const windows = {cwd: 'C:\\Work\\Project', platform: 'win32' as const};
    expect(skillSourcesEqual('.\\Skills', 'c:\\work\\project\\skills', windows)).toBe(true);
  });

  it('ignores remote credentials and query fragments while preserving non-GitHub path case', () => {
    expect(
      skillSourcesEqual(
        'https://token@example.com/Team/Repo.git?token=secret#main',
        'ssh://git@example.com/Team/Repo.git',
        linux,
      ),
    ).toBe(true);
    expect(
      skillSourcesEqual(
        'https://example.com/Team/Repo.git',
        'https://example.com/team/repo.git',
        linux,
      ),
    ).toBe(false);
  });
});
