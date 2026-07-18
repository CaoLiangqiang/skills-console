import {describe, expect, it} from 'vitest';

import type {SkillsCommandPlan} from '../src/adapters/skills-cli/types.js';
import {
  capabilityForFingerprint,
  normalizeSnapshotTargetPlans,
  resolveSnapshotTargetPlans,
} from '../src/application/snapshot-target-resolver.js';
import type {Inventory, SkillInstallation} from '../src/domain/types.js';

function inventoryFixture(): Inventory {
  const projectRoot = '/workspace/project';
  const rootPath = `${projectRoot}/.agents/skills`;
  return {
    environment: {
      cwd: projectRoot,
      projectRoot,
      homeDir: '/home/example',
      platform: 'linux',
      release: '',
      isWsl: false,
      nodeVersion: process.version,
    },
    agents: [],
    roots: [{
      id: 'project-shared',
      path: rootPath,
      scope: 'project',
      kind: 'shared',
      agentIds: ['codex'],
      exists: true,
      readable: true,
      writable: true,
      mutable: true,
      maxDepth: 1,
      excludedDirectoryNames: [],
    }],
    installations: [],
    skills: [],
    diagnostics: [],
    stats: {
      skillCount: 0,
      installationCount: 0,
      detectedAgentCount: 0,
      scannedRootCount: 1,
      errorCount: 0,
      warningCount: 0,
    },
    scannedAt: '2026-07-18T00:00:00.000Z',
  };
}

function plan(kind: 'install' | 'update' | 'remove' | 'repair'): SkillsCommandPlan {
  return {
    kind,
    executable: '/fake/npx',
    args: [],
    cwd: '/workspace/project',
    environment: {},
    displayCommand: `skills ${kind}`,
    mutatesFilesystem: true,
    skillNames: ['example'],
    agentIds: ['codex'],
    scope: 'project',
    source: kind === 'install' || kind === 'update' ? 'owner/repo' : undefined,
    requestedMode: kind === 'install' || kind === 'update' ? 'copy' : undefined,
  };
}

function installation(overrides: Partial<SkillInstallation> = {}): SkillInstallation {
  const path = '/workspace/project/.agents/skills/example';
  return {
    id: 'installation-1',
    skillName: 'example',
    directoryName: 'example',
    description: '',
    manifestPath: `${path}/SKILL.md`,
    path,
    realPath: path,
    scope: 'project',
    rootKind: 'shared',
    agentIds: ['codex'],
    linkKind: 'directory',
    mutable: true,
    source: undefined,
    modifiedAtMs: 0,
    isEffective: true,
    diagnostics: [],
    ...overrides,
  };
}

describe('Snapshot v2 target planning skeleton', () => {
  it('deduplicates identical mutation paths and gives them stable IDs', () => {
    const candidate = {
      skillName: 'example',
      scope: 'project' as const,
      logicalPath: '/workspace/project/.agents/skills/example',
      mutationPath: '/workspace/project/.agents/skills/example',
      allowedRoot: '/workspace/project/.agents/skills',
      origin: 'command-footprint' as const,
      restoreCapability: 'safe' as const,
    };
    const first = normalizeSnapshotTargetPlans([candidate, {...candidate}]);
    const second = normalizeSnapshotTargetPlans([{...candidate}]);
    expect(first).toHaveLength(1);
    expect(first[0]!.id).toBe(second[0]!.id);
  });

  it('rejects ancestor and descendant mutation targets', () => {
    const base = {
      skillName: 'example',
      scope: 'project' as const,
      allowedRoot: '/workspace/project/.agents/skills',
      origin: 'command-footprint' as const,
      restoreCapability: 'safe' as const,
    };
    expect(() => normalizeSnapshotTargetPlans([
      {...base, logicalPath: '/workspace/project/.agents/skills/example', mutationPath: '/workspace/project/.agents/skills/example'},
      {...base, logicalPath: '/workspace/project/.agents/skills/example/nested', mutationPath: '/workspace/project/.agents/skills/example/nested'},
    ])).toThrow(/overlap/);
  });

  it('derives an update from its explicit add footprint instead of a discovered symlink', () => {
    const inventory = inventoryFixture();
    inventory.installations = [installation({
      linkKind: 'symlink',
      realPath: '/external/source/example',
    })];
    const [target] = resolveSnapshotTargetPlans(plan('update'), inventory);
    expect(target).toMatchObject({
      logicalPath: '/workspace/project/.agents/skills/example',
      mutationPath: '/workspace/project/.agents/skills/example',
      origin: 'command-footprint',
      restoreCapability: 'safe',
    });
  });

  it('captures both an internal symlink node and its mutation target', () => {
    const inventory = inventoryFixture();
    inventory.installations = [installation({
      linkKind: 'symlink',
      realPath: '/workspace/project/.agents/skills/.sources/example',
    })];
    const targets = resolveSnapshotTargetPlans(plan('repair'), inventory);
    expect(targets).toHaveLength(2);
    expect(targets).toEqual(expect.arrayContaining([
      expect.objectContaining({
        logicalPath: '/workspace/project/.agents/skills/example',
        mutationPath: '/workspace/project/.agents/skills/example',
        allowedRoot: '/workspace/project/.agents/skills',
        restoreCapability: 'safe',
      }),
      expect.objectContaining({
        logicalPath: '/workspace/project/.agents/skills/example',
        mutationPath: '/workspace/project/.agents/skills/.sources/example',
        allowedRoot: '/workspace/project/.agents/skills',
        restoreCapability: 'safe',
      }),
    ]));
  });

  it('derives install and remove targets from the pinned command footprint', () => {
    const inventory = inventoryFixture();
    expect(resolveSnapshotTargetPlans(plan('install'), inventory)).toMatchObject([{
      logicalPath: '/workspace/project/.agents/skills/example',
      origin: 'command-footprint',
      restoreCapability: 'safe',
    }]);
    expect(resolveSnapshotTargetPlans(plan('remove'), inventory)).toMatchObject([{
      logicalPath: '/workspace/project/.agents/skills/example',
      origin: 'command-footprint',
      restoreCapability: 'safe',
    }]);
  });

  it('trusts a pinned install target for an undetected supported Agent', () => {
    const inventory = inventoryFixture();
    const install = plan('install');
    install.agentIds = ['claude-code'];

    expect(resolveSnapshotTargetPlans(install, inventory)).toMatchObject([{
      logicalPath: '/workspace/project/.claude/skills/example',
      mutationPath: '/workspace/project/.claude/skills/example',
      allowedRoot: '/workspace/project/.claude/skills',
      origin: 'command-footprint',
      restoreCapability: 'safe',
    }]);
  });

  it('turns a special-node fingerprint into an explicit unsupported capability', () => {
    const target = resolveSnapshotTargetPlans(plan('install'), inventoryFixture())[0]!;
    expect(capabilityForFingerprint(target, {
      algorithm: 'sha256-tree-v1',
      nodeKind: 'special',
      digest: '0'.repeat(64),
      entryCount: 1,
      byteCount: 0,
    })).toMatchObject({restoreCapability: 'unsupported-special-node'});
  });
});
