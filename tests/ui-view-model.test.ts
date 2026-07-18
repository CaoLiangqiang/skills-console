import {describe, expect, it} from 'vitest';

import type {Inventory, Diagnostic, SkillInstallation} from '../src/domain/types.js';
import {
  contextFooterActions,
  diagnosticAction,
  diagnosticContextLabel,
  diagnosticManagedKind,
  diagnosticOwnership,
  formatFooterActions,
  historyRestoreAvailability,
  installationOwnership,
  inventoryHealthSummary,
  profileStateLabel,
  resolveLayout,
  visibleWindow,
} from '../src/ui/view-model.js';

function diagnostic(id: string): Diagnostic {
  return {
    id,
    code: 'name-directory-mismatch',
    severity: 'warning',
    message: 'Mismatch.',
    path: '/skills/wrong/SKILL.md',
    skillName: 'right',
  };
}

function inventoryWith(
  itemDiagnostic: Diagnostic,
  rootKind: SkillInstallation['rootKind'],
): Inventory {
  const installation: SkillInstallation = {
    id: 'installation',
    skillName: 'right',
    directoryName: 'wrong',
    description: 'Test.',
    manifestPath: '/skills/wrong/SKILL.md',
    path: '/skills/wrong',
    realPath: '/skills/wrong',
    scope: 'project',
    rootKind,
    agentIds: ['codex'],
    linkKind: 'directory',
    mutable: rootKind === 'agent',
    source: undefined,
    modifiedAtMs: 0,
    isEffective: true,
    diagnostics: [itemDiagnostic],
  };
  return {
    environment: {
      cwd: '/project',
      projectRoot: '/project',
      homeDir: '/home/test',
      platform: 'linux',
      release: 'test',
      isWsl: false,
      nodeVersion: 'v24',
    },
    agents: [],
    roots: [],
    installations: [installation],
    skills: [],
    diagnostics: [itemDiagnostic],
    stats: {
      skillCount: 0,
      installationCount: 1,
      detectedAgentCount: 0,
      scannedRootCount: 0,
      errorCount: 0,
      warningCount: 1,
    },
    scannedAt: new Date(0).toISOString(),
  };
}

describe('TUI view model', () => {
  it('reserves chrome and derives a bounded 80x24 content window', () => {
    expect(resolveLayout(80, 24)).toEqual({
      width: 80,
      height: 24,
      split: false,
      compact: true,
      contentRows: 17,
      listRows: 15,
      dashboardDiagnosticRows: 6,
    });
    expect(resolveLayout(100, 24).split).toBe(true);
    expect(resolveLayout(120, 40).split).toBe(true);
  });

  it('keeps the cursor visible in a dynamic list window', () => {
    const result = visibleWindow(Array.from({length: 30}, (_, index) => index), 29, 15);
    expect(result.offset).toBe(15);
    expect(result.items).toHaveLength(15);
    expect(result.items.at(-1)).toBe(29);
  });

  it('only exposes actions that can act in the current page state', () => {
    const actions = contextFooterActions({
      page: 'doctor',
      ready: true,
      refreshing: false,
      itemCount: 3,
      hasSelection: true,
      selectedSkillMutable: false,
      canRestore: false,
      canFix: false,
      helpOpen: false,
    });
    expect(actions.map((item) => item.key)).toEqual(['\u2190\u2192', '\u2191\u2193', 'r', '?', 'q']);
    expect(formatFooterActions(actions, 56).length).toBeLessThanOrEqual(56);
  });

  it('uses the same contextual action registry for narrow list and detail views', () => {
    const common = {
      page: 'doctor' as const,
      ready: true,
      refreshing: false,
      itemCount: 3,
      hasSelection: true,
      selectedSkillMutable: false,
      canRestore: false,
      canFix: true,
      helpOpen: false,
    };

    expect(
      contextFooterActions({...common, narrowView: 'list'}).map((item) => item.key),
    ).toEqual(['\u2190\u2192', '\u2191\u2193', 'enter', 'f', 'r', '?', 'q']);
    expect(
      contextFooterActions({...common, narrowView: 'detail'}).map((item) => item.key),
    ).toEqual(['\u2190\u2192', 'esc', 'f', 'r', '?', 'q']);
  });

  it('classifies only planned repairs as automatic and marks managed diagnostics', () => {
    const fixable = diagnostic('fixable');
    const managed = diagnostic('managed');
    const manual = diagnostic('manual');

    expect(diagnosticAction(fixable, inventoryWith(fixable, 'agent'), new Set(['fixable']))).toBe('auto-fix');
    expect(diagnosticAction(managed, inventoryWith(managed, 'plugin-cache'), new Set())).toBe('managed-upstream');
    expect(diagnosticAction(manual, inventoryWith(manual, 'agent'), new Set())).toBe('manual');
  });

  it('separates managed upstream findings from local health', () => {
    const managed = {
      ...diagnostic('managed-error'),
      severity: 'error' as const,
    };
    const local = diagnostic('local-warning');
    const inventory = inventoryWith(managed, 'plugin-cache');
    const localInventory = inventoryWith(local, 'agent');
    inventory.installations.push(...localInventory.installations);
    inventory.diagnostics.push(local);

    expect(diagnosticOwnership(managed, inventory)).toBe('managed-upstream');
    expect(diagnosticOwnership(local, inventory)).toBe('local');
    expect(inventoryHealthSummary(inventory)).toEqual({
      localErrorCount: 0,
      localWarningCount: 1,
      upstreamIssueCount: 1,
    });
  });

  it('keeps same-message diagnostics distinguishable by Skill and path', () => {
    const first = diagnostic('first');
    const second = {
      ...diagnostic('second'),
      path: '/other/skills/wrong/SKILL.md',
    };

    expect(diagnosticContextLabel(first)).toBe(
      'Skill right · /skills/wrong/SKILL.md',
    );
    expect(diagnosticContextLabel(second)).toBe(
      'Skill right · /other/skills/wrong/SKILL.md',
    );
  });

  it('identifies plugin-cache diagnostics for actionable upstream guidance', () => {
    const managed = diagnostic('managed-cache');
    const local = diagnostic('local-cache');

    expect(
      diagnosticManagedKind(
        managed,
        inventoryWith(managed, 'plugin-cache'),
      ),
    ).toBe('plugin-cache');
    expect(
      diagnosticManagedKind(local, inventoryWith(local, 'agent')),
    ).toBeUndefined();
  });

  it('reports source ownership independently from source identity', () => {
    const item = inventoryWith(diagnostic('ownership'), 'plugin-cache').installations[0]!;
    expect(item.source).toBeUndefined();
    expect(installationOwnership(item)).toBe('managed-upstream');
    expect(
      installationOwnership({
        ...item,
        rootKind: 'agent',
        mutable: false,
      }),
    ).toBe('read-only');
  });

  it('does not expose automatic restore for legacy v1 History', () => {
    expect(
      historyRestoreAvailability({
        schemaVersion: 1,
        id: 'legacy',
        kind: 'update',
        status: 'succeeded',
        startedAt: '2026-07-18T00:00:00.000Z',
        finishedAt: '2026-07-18T00:00:01.000Z',
        command: 'skills update example',
        cwd: '/project',
        skillNames: ['example'],
        agentIds: ['codex'],
        scope: 'project',
        snapshotId: 'snapshot',
        exitCode: 0,
        verificationStatus: 'verified',
        verificationMessages: [],
        logs: [],
        error: undefined,
      }),
    ).toEqual({
      eligible: false,
      reason: 'legacy-unverified',
      message: 'Legacy snapshot has no verified post-state; automatic restore is disabled.',
    });
  });

  it('only exposes verified Snapshot v2 records that are not running or restored', () => {
    const eligible = {
      schemaVersion: 1 as const,
      id: 'safe-v2',
      kind: 'update' as const,
      status: 'succeeded' as const,
      startedAt: '2026-07-18T00:00:00.000Z',
      finishedAt: '2026-07-18T00:00:01.000Z',
      command: 'skills update example',
      cwd: '/project',
      skillNames: ['example'],
      agentIds: ['codex'],
      scope: 'project' as const,
      snapshotId: 'snapshot-v2',
      snapshotPhase: 'finalized' as const,
      exitCode: 0,
      verificationStatus: 'verified' as const,
      verificationMessages: [],
      logs: [],
      error: undefined,
      restoreSafety: 'verified-v2' as const,
      restoreSafetyMessage: 'Verified and ready.',
    };

    expect(historyRestoreAvailability(eligible)).toEqual({
      eligible: true,
      reason: 'verified-v2',
      message: 'Verified and ready.',
    });
    expect(historyRestoreAvailability({...eligible, status: 'running'}).reason).toBe('running');
    expect(historyRestoreAvailability({...eligible, status: 'restored'}).reason).toBe('already-restored');
  });

  it('does not describe unknown profile sources as satisfied', () => {
    expect(
      profileStateLabel({
        hasDrift: true,
        hasActionableChanges: false,
        hasBlockedChanges: true,
      }),
    ).toBe('blocked drift');
    expect(
      profileStateLabel({
        hasDrift: true,
        hasActionableChanges: true,
        hasBlockedChanges: true,
      }),
    ).toBe('actionable + blocked drift');
    expect(
      profileStateLabel({
        hasDrift: false,
        hasActionableChanges: false,
        hasBlockedChanges: false,
      }),
    ).toBe('desired state satisfied');
  });
});
