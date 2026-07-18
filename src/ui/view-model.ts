import type {
  Inventory,
  Diagnostic,
  RootKind,
  SkillInstallation,
} from '../domain/types.js';
import type {OperationRecord} from '../domain/operations.js';

export type PageId =
  | 'dashboard'
  | 'skills'
  | 'agents'
  | 'doctor'
  | 'profiles'
  | 'history';

export interface LayoutMetrics {
  width: number;
  height: number;
  split: boolean;
  compact: boolean;
  contentRows: number;
  listRows: number;
  dashboardDiagnosticRows: number;
}

const HEADER_ROWS = 4;
const CONTENT_MARGIN_ROWS = 1;
const FOOTER_ROWS = 2;

export function resolveLayout(columns?: number, rows?: number): LayoutMetrics {
  const width = Math.max(40, Math.floor(columns ?? 120));
  const height = Math.max(1, Math.floor(rows ?? 40));
  const contentRows = Math.max(
    1,
    height - HEADER_ROWS - CONTENT_MARGIN_ROWS - FOOTER_ROWS,
  );
  const compact = width < 90;

  return {
    width,
    height,
    split: width >= 100,
    compact,
    contentRows,
    listRows: Math.max(1, contentRows - 2),
    dashboardDiagnosticRows: Math.max(
      1,
      Math.min(6, contentRows - (compact ? 8 : 10)),
    ),
  };
}

export function visibleWindow<T>(
  items: T[],
  cursor: number,
  size: number,
): {items: T[]; offset: number} {
  const windowSize = Math.max(1, size);
  const safeCursor = Math.max(0, Math.min(cursor, Math.max(0, items.length - 1)));
  const offset = Math.max(
    0,
    Math.min(safeCursor - Math.floor(windowSize / 2), items.length - windowSize),
  );
  return {items: items.slice(offset, offset + windowSize), offset};
}

export type DiagnosticAction = 'auto-fix' | 'manual' | 'managed-upstream';

function isManagedRootKind(rootKind: RootKind): boolean {
  return rootKind === 'plugin-cache' || rootKind === 'system';
}

function pathBelongsTo(path: string, rootPath: string, platform: NodeJS.Platform): boolean {
  const normalize = (value: string) => {
    const normalized = value.replaceAll('\\', '/').replace(/\/+$/, '');
    return platform === 'win32' ? normalized.toLowerCase() : normalized;
  };
  const candidate = normalize(path);
  const root = normalize(rootPath);
  return candidate === root || candidate.startsWith(`${root}/`);
}

export type DiagnosticOwnership = 'local' | 'managed-upstream';

function diagnosticRootKinds(
  diagnostic: Diagnostic,
  inventory: Inventory,
): RootKind[] {
  const directInstallations = inventory.installations.filter((candidate) =>
    candidate.diagnostics.some((item) => item.id === diagnostic.id),
  );
  return [
    ...new Set(
      directInstallations.length > 0
        ? directInstallations.map((candidate) => candidate.rootKind)
        : diagnostic.path
          ? [
              ...inventory.installations
                .filter((candidate) =>
                  pathBelongsTo(
                    diagnostic.path as string,
                    candidate.path,
                    inventory.environment.platform,
                  ),
                )
                .map((candidate) => candidate.rootKind),
              ...inventory.roots
                .filter((candidate) =>
                  pathBelongsTo(
                    diagnostic.path as string,
                    candidate.path,
                    inventory.environment.platform,
                  ),
                )
                .map((candidate) => candidate.kind),
            ]
          : [],
    ),
  ];
}

export function diagnosticOwnership(
  diagnostic: Diagnostic,
  inventory: Inventory,
): DiagnosticOwnership {
  const matchingKinds = diagnosticRootKinds(diagnostic, inventory);
  return matchingKinds.length > 0 && matchingKinds.every(isManagedRootKind)
    ? 'managed-upstream'
    : 'local';
}

export function diagnosticManagedKind(
  diagnostic: Diagnostic,
  inventory: Inventory,
): 'plugin-cache' | 'system' | undefined {
  if (diagnosticOwnership(diagnostic, inventory) !== 'managed-upstream') {
    return undefined;
  }
  const matchingKinds = diagnosticRootKinds(diagnostic, inventory);
  if (matchingKinds.every((kind) => kind === 'plugin-cache')) {
    return 'plugin-cache';
  }
  if (matchingKinds.every((kind) => kind === 'system')) {
    return 'system';
  }
  return undefined;
}

export function diagnosticContextLabel(diagnostic: Diagnostic): string {
  const subject = diagnostic.skillName
    ? `Skill ${diagnostic.skillName}`
    : diagnostic.code;
  return diagnostic.path ? `${subject} · ${diagnostic.path}` : subject;
}

export interface InventoryHealthSummary {
  localErrorCount: number;
  localWarningCount: number;
  upstreamIssueCount: number;
}

export function inventoryHealthSummary(
  inventory: Inventory,
): InventoryHealthSummary {
  const summary: InventoryHealthSummary = {
    localErrorCount: 0,
    localWarningCount: 0,
    upstreamIssueCount: 0,
  };

  for (const diagnostic of inventory.diagnostics) {
    if (diagnostic.severity !== 'error' && diagnostic.severity !== 'warning') {
      continue;
    }
    if (diagnosticOwnership(diagnostic, inventory) === 'managed-upstream') {
      summary.upstreamIssueCount += 1;
    } else if (diagnostic.severity === 'error') {
      summary.localErrorCount += 1;
    } else {
      summary.localWarningCount += 1;
    }
  }

  return summary;
}

export type InstallationOwnership =
  | 'user-managed'
  | 'managed-upstream'
  | 'read-only';

export function installationOwnership(
  installation: SkillInstallation,
): InstallationOwnership {
  if (isManagedRootKind(installation.rootKind)) {
    return 'managed-upstream';
  }
  return installation.mutable ? 'user-managed' : 'read-only';
}

export interface HistoryRestoreAvailability {
  eligible: boolean;
  reason:
    | 'verified-v2'
    | 'legacy-unverified'
    | 'unavailable'
    | 'running'
    | 'already-restored';
  message: string;
}

export function historyRestoreAvailability(
  record: OperationRecord,
): HistoryRestoreAvailability {
  if (record.status === 'running') {
    return {
      eligible: false,
      reason: 'running',
      message: 'Operation is still running; restore is unavailable.',
    };
  }
  if (record.status === 'restored') {
    return {
      eligible: false,
      reason: 'already-restored',
      message: 'Operation has already been restored.',
    };
  }
  if (record.restoreSafety === 'verified-v2') {
    return {
      eligible: true,
      reason: 'verified-v2',
      message:
        record.restoreSafetyMessage ??
        'Verified Snapshot v2 is eligible for conflict-checked restore.',
    };
  }
  if (record.restoreSafety === 'unavailable') {
    return {
      eligible: false,
      reason: 'unavailable',
      message: record.restoreSafetyMessage ?? 'Restore is unavailable.',
    };
  }
  return {
    eligible: false,
    reason: 'legacy-unverified',
    message:
      record.restoreSafetyMessage ??
      'Legacy snapshot has no verified post-state; automatic restore is disabled.',
  };
}

export function diagnosticAction(
  diagnostic: Diagnostic,
  inventory: Inventory,
  fixableDiagnosticIds: ReadonlySet<string>,
): DiagnosticAction {
  if (fixableDiagnosticIds.has(diagnostic.id)) {
    return 'auto-fix';
  }

  if (diagnosticOwnership(diagnostic, inventory) === 'managed-upstream') {
    return 'managed-upstream';
  }

  return 'manual';
}

export function profileStateLabel(input: {
  hasDrift: boolean;
  hasActionableChanges: boolean;
  hasBlockedChanges: boolean;
}):
  | 'actionable drift'
  | 'blocked drift'
  | 'actionable + blocked drift'
  | 'desired state satisfied' {
  if (!input.hasDrift) {
    return 'desired state satisfied';
  }
  if (input.hasActionableChanges && input.hasBlockedChanges) {
    return 'actionable + blocked drift';
  }
  if (input.hasBlockedChanges) {
    return 'blocked drift';
  }
  return 'actionable drift';
}

export interface FooterAction {
  key: string;
  label: string;
  priority: number;
}

export interface FooterActionContext {
  page: PageId;
  ready: boolean;
  refreshing: boolean;
  itemCount: number;
  hasSelection: boolean;
  selectedSkillMutable: boolean;
  canRestore: boolean;
  canFix: boolean;
  profileAction?: 'export' | 'apply';
  helpOpen: boolean;
  narrowView?: 'list' | 'detail';
}

function action(key: string, label: string, priority = 50): FooterAction {
  return {key, label, priority};
}

export function contextFooterActions(context: FooterActionContext): FooterAction[] {
  if (context.helpOpen) {
    return [action('?', 'close', 100), action('q', 'quit', 100)];
  }

  const actions: FooterAction[] = [action('\u2190\u2192', 'page', 100)];
  if (context.itemCount > 1 && context.narrowView !== 'detail') {
    actions.push(action('\u2191\u2193', 'move', 90));
  }
  if (context.narrowView === 'list' && context.hasSelection) {
    actions.push(action('enter', 'details', 100));
  } else if (context.narrowView === 'detail') {
    actions.push(action('esc', 'back', 100));
  }

  if (context.page === 'skills') {
    actions.push(action('/', 'search', 95));
    if (context.ready) {
      actions.push(action('i', 'install', 60));
    }
    if (context.ready && context.hasSelection && context.selectedSkillMutable) {
      actions.push(action('u/d', 'change', 95));
    }
  } else if (context.page === 'dashboard' && context.ready) {
    actions.push(action('i', 'install', 80));
  } else if (context.page === 'doctor' && context.canFix) {
    actions.push(action('f', 'fix', 95));
  } else if (context.page === 'history' && context.canRestore) {
    actions.push(action('z', 'restore', 95));
  } else if (context.page === 'profiles' && context.profileAction) {
    actions.push(action('p', context.profileAction, 95));
  }

  if (!context.refreshing) {
    actions.push(action('r', 'scan', 40));
  }
  actions.push(action('?', 'help', 100), action('q', 'quit', 100));
  return actions;
}

export function formatFooterActions(actions: FooterAction[], maxWidth: number): string {
  const width = Math.max(0, maxWidth);
  const selected = [...actions];
  const render = () => selected.map((item) => `${item.key} ${item.label}`).join('  ');

  while (render().length > width && selected.length > 1) {
    const removable = selected
      .map((item, index) => ({item, index}))
      .filter(({item}) => item.priority < 100)
      .sort((left, right) => left.item.priority - right.item.priority)[0];
    if (!removable) {
      break;
    }
    selected.splice(removable.index, 1);
  }

  const value = render();
  return value.length <= width ? value : value.slice(0, width);
}
