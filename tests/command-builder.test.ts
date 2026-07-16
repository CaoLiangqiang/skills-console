import {describe, expect, it} from 'vitest';

import {
  buildInstallPlan,
  buildRemovePlan,
  buildSourcePreviewPlan,
  buildUpdatePlan,
} from '../src/adapters/skills-cli/command-builder.js';
import type {SkillsCliRuntime} from '../src/adapters/skills-cli/types.js';

const runtime: SkillsCliRuntime = {
  executable: '/fake/node',
  prefixArgs: ['/fake/skills.mjs'],
  displayPrefix: ['npx', 'skills@1.5.17'],
  environment: {DISABLE_TELEMETRY: '1'},
  version: '1.5.17',
};

describe('skills command builder', () => {
  it('builds a read-only source preview', () => {
    const plan = buildSourcePreviewPlan('owner/repo', '/project', runtime);

    expect(plan.args).toEqual(['/fake/skills.mjs', 'add', 'owner/repo', '--list']);
    expect(plan.mutatesFilesystem).toBe(false);
    expect(plan.displayCommand).toBe('npx skills@1.5.17 add owner/repo --list');
  });

  it('builds a non-interactive project symlink install', () => {
    const plan = buildInstallPlan(
      {
        source: 'owner/repo',
        skillNames: ['alpha-skill', 'beta-skill'],
        agentIds: ['codex', 'claude-code'],
        scope: 'project',
        mode: 'symlink',
        cwd: '/project',
      },
      runtime,
    );

    expect(plan.args).toEqual([
      '/fake/skills.mjs',
      'add',
      'owner/repo',
      '--skill',
      'alpha-skill',
      '--skill',
      'beta-skill',
      '--agent',
      'codex',
      'claude-code',
      '--yes',
    ]);
    expect(plan.mutatesFilesystem).toBe(true);
  });

  it('adds scope and copy flags when requested', () => {
    const plan = buildInstallPlan(
      {
        source: './skills',
        skillNames: ['alpha-skill'],
        agentIds: ['codex'],
        scope: 'user',
        mode: 'copy',
        cwd: '/project',
      },
      runtime,
    );

    expect(plan.args).toContain('--global');
    expect(plan.args).toContain('--copy');
  });

  it('builds update and removal plans without shell strings', () => {
    const update = buildUpdatePlan(
      {skillNames: ['alpha-skill'], scope: 'project', cwd: '/project'},
      runtime,
    );
    const remove = buildRemovePlan(
      {
        skillNames: ['alpha-skill'],
        agentIds: ['codex'],
        scope: 'user',
        cwd: '/project',
      },
      runtime,
    );

    expect(update.args).toEqual([
      '/fake/skills.mjs',
      'update',
      'alpha-skill',
      '--project',
      '--yes',
    ]);
    expect(remove.args).toEqual([
      '/fake/skills.mjs',
      'remove',
      'alpha-skill',
      '--agent',
      'codex',
      '--global',
      '--yes',
    ]);
  });

  it('rejects unsafe names and empty targets', () => {
    expect(() =>
      buildInstallPlan(
        {
          source: 'owner/repo',
          skillNames: ['bad;name'],
          agentIds: ['codex'],
          scope: 'project',
          mode: 'symlink',
          cwd: '/project',
        },
        runtime,
      ),
    ).toThrow(/Invalid skill name/);
    expect(() =>
      buildRemovePlan(
        {skillNames: ['alpha-skill'], agentIds: [], scope: 'project', cwd: '/project'},
        runtime,
      ),
    ).toThrow(/target agent/);
  });

  it('redacts credentials from command previews while preserving execution args', () => {
    const plan = buildSourcePreviewPlan(
      'https://secret-token@github.com/owner/repo.git?token=another-secret',
      '/project',
      runtime,
    );

    expect(plan.args.join(' ')).toContain('secret-token');
    expect(plan.displayCommand).not.toContain('secret-token');
    expect(plan.displayCommand).not.toContain('another-secret');
    expect(plan.displayCommand).toContain('https://***@github.com');
  });
});
