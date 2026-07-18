import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {Box, Spacer, Text, useApp, useInput, useStdout} from 'ink';

import {buildInventory} from '../application/build-inventory.js';
import {listHistoryRecords} from '../application/history-store.js';
import type {OperationRecord} from '../domain/operations.js';
import type {
  AgentHost,
  Diagnostic,
  Inventory,
  SkillGroup,
} from '../domain/types.js';
import {OperationWizard, type WizardRequest} from './OperationWizard.js';
import {RestoreWizard} from './RestoreWizard.js';
import {SKILLS_CONSOLE_VERSION} from '../version.js';
import {DoctorFixWizard} from './DoctorFixWizard.js';
import {resolveDataRoot} from '../platform/data-paths.js';
import type {ProfileDiff, ProfileDiffEntry, SkillsProfile} from '../domain/profile.js';
import {
  defaultProfilePath,
  loadProfile,
} from '../application/profile-store.js';
import {diffProfile} from '../application/profile-diff.js';
import {ProfileWizard} from './ProfileWizard.js';
import {buildDoctorFixPlan} from '../application/doctor-fixes.js';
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
  type DiagnosticAction,
  type FooterAction,
  type PageId,
} from './view-model.js';
import {TESTED_SKILLS_VERSION} from '../adapters/skills-cli/command-builder.js';

type InventoryState =
  | {status: 'loading'; inventory?: Inventory}
  | {status: 'ready'; inventory: Inventory}
  | {status: 'error'; inventory?: Inventory; message: string};

export type ProfileUiState =
  | {status: 'loading'; path: string}
  | {status: 'missing'; path: string}
  | {status: 'loaded'; path: string; profile: SkillsProfile; diff: ProfileDiff}
  | {status: 'error'; path: string; message: string};

export interface AppInitialData {
  inventory: Inventory;
  historyRecords?: OperationRecord[];
  profileState?: ProfileUiState;
  fixableDiagnosticIds?: ReadonlySet<string>;
}

export interface AppProps {
  initialData?: AppInitialData;
  initialPage?: PageId;
}

const pages: Array<{id: PageId; label: string}> = [
  {id: 'dashboard', label: 'Dashboard'},
  {id: 'skills', label: 'Skills'},
  {id: 'agents', label: 'Agents'},
  {id: 'doctor', label: 'Doctor'},
  {id: 'profiles', label: 'Profiles'},
  {id: 'history', label: 'History'},
];

function compactPath(path: string, homeDir: string): string {
  return path === homeDir || path.startsWith(`${homeDir}/`)
    ? `~${path.slice(homeDir.length)}`
    : path;
}

function truncate(value: string, maxLength: number): string {
  if (maxLength <= 1) {
    return value.slice(0, maxLength);
  }
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}

function truncateMiddle(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  if (maxLength <= 1) {
    return value.slice(0, maxLength);
  }
  const available = maxLength - 1;
  const start = Math.ceil(available / 2);
  const end = Math.floor(available / 2);
  return `${value.slice(0, start)}…${value.slice(value.length - end)}`;
}

function boundedDiagnosticContext(
  diagnostic: Diagnostic,
  maxLength: number,
): string {
  const full = diagnosticContextLabel(diagnostic);
  if (full.length <= maxLength || !diagnostic.path) {
    return truncate(full, maxLength);
  }
  const subject = diagnostic.skillName
    ? `Skill ${diagnostic.skillName}`
    : diagnostic.code;
  const pathLength = Math.max(5, maxLength - subject.length - 3);
  return `${subject} · ${truncateMiddle(diagnostic.path, pathLength)}`;
}

function statusSymbol(group: SkillGroup): {symbol: string; color: 'red' | 'yellow' | 'green'} {
  if (group.errorCount > 0) {
    return {symbol: '×', color: 'red'};
  }
  if (group.warningCount > 0) {
    return {symbol: '!', color: 'yellow'};
  }
  return {symbol: '✓', color: 'green'};
}

function severityColor(severity: Diagnostic['severity']): 'red' | 'yellow' | 'blue' {
  return severity === 'error' ? 'red' : severity === 'warning' ? 'yellow' : 'blue';
}

function Header({
  activePage,
  inventory,
  width,
}: {
  activePage: PageId;
  inventory: Inventory;
  width: number;
}) {
  const health = inventoryHealthSummary(inventory);
  const localStatus =
    health.localErrorCount > 0
      ? `${health.localErrorCount} local error${health.localErrorCount === 1 ? '' : 's'}`
      : health.localWarningCount > 0
        ? `${health.localWarningCount} local warning${health.localWarningCount === 1 ? '' : 's'}`
        : 'healthy';
  const statusLength =
    localStatus.length +
    (health.upstreamIssueCount > 0
      ? ` · ${health.upstreamIssueCount} upstream`.length
      : 0);
  const projectPathWidth = Math.max(12, Math.min(42, width - statusLength - 34));

  return (
    <Box flexDirection="column">
      <Box borderStyle="round" borderColor="cyan" paddingX={1}>
        <Text bold color="cyan">
          SKILLS CONSOLE
        </Text>
        <Text dimColor>
          {'  '}
          {inventory.environment.isWsl
            ? 'WSL'
            : inventory.environment.platform.toUpperCase()}
          {'  '}·{'  '}
          {truncate(
            compactPath(inventory.environment.projectRoot, inventory.environment.homeDir),
            projectPathWidth,
          )}
        </Text>
        <Spacer />
        <Text
          color={
            health.localErrorCount > 0
              ? 'red'
              : health.localWarningCount > 0
                ? 'yellow'
                : 'green'
          }
        >
          {localStatus}
        </Text>
        {health.upstreamIssueCount > 0 ? (
          <Text color="yellow"> · {health.upstreamIssueCount} upstream</Text>
        ) : null}
      </Box>
      <Box paddingX={1} gap={2}>
        {pages.map((page) => (
          <Text
            key={page.id}
            bold={activePage === page.id}
            {...(activePage === page.id ? {color: 'cyan' as const} : {})}
            inverse={activePage === page.id}
          >
            {' '}
            {page.label}
            {' '}
          </Text>
        ))}
      </Box>
    </Box>
  );
}

function Stat({label, value, color}: {label: string; value: number; color?: 'red' | 'yellow' | 'cyan'}) {
  return (
    <Box borderStyle="round" paddingX={1} minWidth={18}>
      <Text dimColor>{label}</Text>
      <Spacer />
      <Text bold {...(color ? {color} : {})}>
        {value}
      </Text>
    </Box>
  );
}

function DashboardPage({
  inventory,
  width,
  compact,
  diagnosticRows,
}: {
  inventory: Inventory;
  width: number;
  compact: boolean;
  diagnosticRows: number;
}) {
  const {stats, environment} = inventory;
  const health = inventoryHealthSummary(inventory);
  const localIssueCount = health.localErrorCount + health.localWarningCount;
  const visibleDiagnosticCount = Math.max(1, Math.floor(diagnosticRows / 2));

  return (
    <Box flexDirection="column" paddingX={1}>
      {compact ? (
        <Text>
          <Text color="cyan" bold>{stats.skillCount}</Text> skills · {stats.installationCount}{' '}
          installs · {stats.detectedAgentCount} agents ·{' '}
          <Text color={health.localErrorCount > 0 ? 'red' : 'yellow'}>
            {localIssueCount} local issues
          </Text>
          {' · '}
          <Text color="yellow">{health.upstreamIssueCount} upstream</Text>
        </Text>
      ) : (
        <Box gap={1}>
          <Stat label="Skills" value={stats.skillCount} color="cyan" />
          <Stat label="Installs" value={stats.installationCount} />
          <Stat label="Agents" value={stats.detectedAgentCount} />
          <Stat
            label="Local issues"
            value={localIssueCount}
            color={health.localErrorCount > 0 ? 'red' : 'yellow'}
          />
          <Stat label="Upstream" value={health.upstreamIssueCount} color="yellow" />
        </Box>
      )}

      <Box flexDirection="column" marginTop={1}>
        <Text bold>Environment</Text>
        <Text>
          <Text dimColor>Project  </Text>
          {truncate(compactPath(environment.projectRoot, environment.homeDir), Math.max(12, width - 12))}
        </Text>
        <Text>
          <Text dimColor>Runtime  </Text>
          {environment.nodeVersion} · skills {TESTED_SKILLS_VERSION} bundled ·{' '}
          {stats.scannedRootCount} roots scanned
        </Text>
        <Text>
          <Text dimColor>Scanned  </Text>
          {new Date(inventory.scannedAt).toLocaleTimeString()}
        </Text>
      </Box>

      <Box flexDirection="column" marginTop={1}>
        <Text bold>Attention</Text>
        {inventory.diagnostics.length === 0 ? (
          <Text color="green">✓ No inventory problems detected.</Text>
        ) : (
          inventory.diagnostics.slice(0, visibleDiagnosticCount).map((item) => {
            const ownership =
              diagnosticOwnership(item, inventory) === 'managed-upstream'
                ? 'upstream'
                : 'local';
            return (
              <Box key={item.id} flexDirection="column">
                <Text color={severityColor(item.severity)} wrap="truncate-end">
                  {item.severity === 'error' ? '×' : item.severity === 'warning' ? '!' : 'i'}{' '}
                  {item.message}
                </Text>
                <Text dimColor wrap="truncate-middle">
                  {'  '}[{ownership}]{' '}
                  {boundedDiagnosticContext(
                    item,
                    Math.max(12, width - ownership.length - 7),
                  )}
                </Text>
              </Box>
            );
          })
        )}
      </Box>
    </Box>
  );
}

function SkillsPage({
  inventory,
  skills,
  cursor,
  width,
  split,
  listRows,
  detailOpen,
}: {
  inventory: Inventory;
  skills: SkillGroup[];
  cursor: number;
  width: number;
  split: boolean;
  listRows: number;
  detailOpen: boolean;
}) {
  const selected = skills[cursor];
  const window = visibleWindow(skills, cursor, listRows);
  const listWidth = split ? Math.floor(width * 0.43) : width - 4;
  const effectiveInstallation = selected?.installations.find((item) => item.isEffective);
  const effectiveOwnership = effectiveInstallation
    ? installationOwnership(effectiveInstallation)
    : undefined;
  const ownershipLabel =
    effectiveOwnership === 'managed-upstream'
      ? 'managed upstream'
      : effectiveOwnership === 'user-managed'
        ? 'user-managed'
        : 'read-only';

  return (
    <Box flexDirection={split ? 'row' : 'column'} paddingX={1} gap={1}>
      {(split || !detailOpen) && <Box flexDirection="column" width={listWidth}>
        <Text bold>
          Skills <Text dimColor>({skills.length})</Text>
        </Text>
        {window.items.length === 0 ? (
          <Text dimColor>No skills match the current search.</Text>
        ) : (
          window.items.map((group, localIndex) => {
            const absoluteIndex = window.offset + localIndex;
            const status = statusSymbol(group);
            return (
              <Box key={group.name}>
                <Text {...(absoluteIndex === cursor ? {color: 'cyan' as const} : {})}>
                  {absoluteIndex === cursor ? '›' : ' '}{' '}
                </Text>
                <Text color={status.color}>{status.symbol} </Text>
                <Text bold={absoluteIndex === cursor}>
                  {truncate(group.name, Math.max(12, listWidth - 20)).padEnd(Math.max(12, listWidth - 20))}
                </Text>
                <Text dimColor>
                  {String(group.installations.length).padStart(2)} · {String(group.agentIds.length).padStart(2)}a
                </Text>
              </Box>
            );
          })
        )}
        {skills.length > listRows && (
          <Text dimColor>
            {cursor + 1}/{skills.length} · use ↑↓ to scroll
          </Text>
        )}
      </Box>}

      {(split || detailOpen) && selected && (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor="gray"
          paddingX={1}
          flexGrow={1}
        >
          <Text bold color="cyan" wrap="truncate-end">
            {selected.name}
          </Text>
          <Text wrap="truncate-end">{selected.description}</Text>
          <Text wrap="truncate-end">
            <Text dimColor>Agents  </Text>
            {selected.agentIds.join(', ')}
          </Text>
          <Text wrap="truncate-end">
            <Text dimColor>Scopes  </Text>
            {selected.scopes.join(', ')}
          </Text>
          <Text>
            <Text dimColor>Copies  </Text>
            {selected.installations.length}
          </Text>
          <Text wrap="truncate-middle">
            <Text dimColor>Source  </Text>
            {effectiveInstallation?.source ?? 'unknown'}
          </Text>
          <Text>
            <Text dimColor>Owner   </Text>
            {ownershipLabel}
          </Text>
          <Box flexDirection="column" marginTop={1}>
            {selected.installations.slice(0, Math.max(1, listRows - 8)).map((installation) => (
              <Text key={installation.id} wrap="truncate-middle">
                <Text color={installation.isEffective ? 'green' : 'gray'}>
                  {installation.isEffective ? '●' : '○'}{' '}
                </Text>
                <Text dimColor>{installation.scope.padEnd(7)} </Text>
                {compactPath(installation.path, inventory.environment.homeDir)}
                {installationOwnership(installation) === 'managed-upstream' ? (
                  <Text color="yellow"> [managed upstream]</Text>
                ) : installationOwnership(installation) === 'read-only' ? (
                  <Text dimColor> [read-only]</Text>
                ) : null}
              </Text>
            ))}
          </Box>
        </Box>
      )}
    </Box>
  );
}

function AgentsPage({
  agents,
  cursor,
  width,
  split,
  listRows,
  detailOpen,
}: {
  agents: AgentHost[];
  cursor: number;
  width: number;
  split: boolean;
  listRows: number;
  detailOpen: boolean;
}) {
  const window = visibleWindow(agents, cursor, listRows);
  const selected = agents[cursor];

  return (
    <Box flexDirection={split ? 'row' : 'column'} paddingX={1} gap={1}>
      {(split || !detailOpen) && <Box flexDirection="column" width={split ? 38 : width - 4}>
        <Text bold>Known agents</Text>
        {window.items.map((agent, localIndex) => {
          const absoluteIndex = window.offset + localIndex;
          return (
            <Text
              key={agent.id}
              wrap="truncate-end"
              {...(absoluteIndex === cursor ? {color: 'cyan' as const} : {})}
            >
              {absoluteIndex === cursor ? '›' : ' '} {agent.detected ? '●' : '○'}{' '}
              {truncate(agent.displayName, 20).padEnd(20)} <Text dimColor>{agent.roots.length} roots</Text>
            </Text>
          );
        })}
        {agents.length > listRows ? (
          <Text dimColor>{cursor + 1}/{agents.length} · use ↑↓ to scroll</Text>
        ) : null}
      </Box>}
      {(split || detailOpen) && selected && (
        <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1} flexGrow={1}>
          <Text
            bold
            wrap="truncate-end"
            {...(selected.detected ? {color: 'green' as const} : {})}
          >
            {selected.displayName} · {selected.detected ? 'detected' : 'not detected'}
          </Text>
          {selected.detectionReasons.slice(0, Math.max(1, listRows - 5)).map((reason) => (
            <Text key={reason} dimColor wrap="truncate-end">
              {reason}
            </Text>
          ))}
          <Box flexDirection="column" marginTop={1}>
            {selected.roots.length === 0 ? (
              <Text dimColor>No active skill roots.</Text>
            ) : (
              selected.roots.slice(0, Math.max(1, listRows - selected.detectionReasons.length - 5)).map((root) => (
                <Text key={root.id} wrap="truncate-middle">
                  {root.exists ? (root.readable ? '✓' : '×') : '○'} {root.scope.padEnd(7)}{' '}
                  {compactPath(root.path, root.path.startsWith('/') ? root.path.split('/').slice(0, 3).join('/') : '')}
                </Text>
              ))
            )}
          </Box>
        </Box>
      )}
    </Box>
  );
}

function DoctorPage({
  diagnostics,
  cursor,
  width,
  split,
  listRows,
  inventory,
  fixableDiagnosticIds,
  detailOpen,
}: {
  diagnostics: Diagnostic[];
  cursor: number;
  width: number;
  split: boolean;
  listRows: number;
  inventory: Inventory;
  fixableDiagnosticIds: ReadonlySet<string>;
  detailOpen: boolean;
}) {
  const visibleItemCount = Math.max(1, Math.floor(listRows / 2));
  const window = visibleWindow(diagnostics, cursor, visibleItemCount);
  const selected = diagnostics[cursor];
  const disposition = selected
    ? diagnosticAction(selected, inventory, fixableDiagnosticIds)
    : undefined;
  const managedKind = selected
    ? diagnosticManagedKind(selected, inventory)
    : undefined;
  const listWidth = split ? Math.floor(width * 0.54) : width - 4;
  const dispositionLabel = (value: DiagnosticAction) =>
    value === 'auto-fix' ? 'auto-fix' : value === 'managed-upstream' ? 'managed' : 'manual';

  return (
    <Box flexDirection={split ? 'row' : 'column'} paddingX={1} gap={1}>
      {(split || !detailOpen) && <Box flexDirection="column" width={listWidth}>
        <Text bold>
          Diagnostics <Text dimColor>({diagnostics.length})</Text>
        </Text>
        {diagnostics.length === 0 ? (
          <Text color="green">✓ No problems detected.</Text>
        ) : (
          window.items.map((item, localIndex) => {
            const absoluteIndex = window.offset + localIndex;
            const itemDisposition = diagnosticAction(item, inventory, fixableDiagnosticIds);
            const ownership =
              diagnosticOwnership(item, inventory) === 'managed-upstream'
                ? 'upstream'
                : 'local';
            return (
              <Box key={item.id} flexDirection="column">
                <Text
                  wrap="truncate-end"
                  {...(absoluteIndex === cursor ? {color: 'cyan' as const} : {})}
                >
                  {absoluteIndex === cursor ? '›' : ' '}{' '}
                  <Text color={severityColor(item.severity)}>
                    {item.severity === 'error' ? '×' : item.severity === 'warning' ? '!' : 'i'}{' '}
                  </Text>
                  {item.message}
                </Text>
                <Text
                  dimColor
                  wrap="truncate-middle"
                  {...(absoluteIndex === cursor ? {color: 'cyan' as const} : {})}
                >
                  {'  '}[{ownership}] [{dispositionLabel(itemDisposition)}]{' '}
                  {boundedDiagnosticContext(
                    item,
                    Math.max(
                      12,
                      listWidth -
                        ownership.length -
                        dispositionLabel(itemDisposition).length -
                        10,
                    ),
                  )}
                </Text>
              </Box>
            );
          })
        )}
        {diagnostics.length > visibleItemCount ? (
          <Text dimColor>{cursor + 1}/{diagnostics.length} · use ↑↓ to scroll</Text>
        ) : null}
      </Box>}
      {(split || detailOpen) && selected && disposition && (
        <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1} flexGrow={1}>
          <Text bold color={severityColor(selected.severity)}>
            {selected.severity.toUpperCase()} · {selected.code}
          </Text>
          <Text wrap="truncate-end">{selected.message}</Text>
          {selected.skillName && (
            <Text>
              <Text dimColor>Skill  </Text>
              {selected.skillName}
            </Text>
          )}
          {selected.path && (
            <Text wrap="truncate-middle">
              <Text dimColor>Path   </Text>
              {selected.path}
            </Text>
          )}
          <Box marginTop={1}>
            {disposition === 'auto-fix' ? (
              <Text color="green">Auto-fix available · press f for a reversible repair.</Text>
            ) : disposition === 'managed-upstream' && managedKind === 'plugin-cache' ? (
              <Text color="yellow">
                Plugin cache · do not edit cached files. Update or reinstall the plugin; report
                the issue upstream if it remains.
              </Text>
            ) : disposition === 'managed-upstream' ? (
              <Text color="yellow">Managed upstream · change the source package and rescan.</Text>
            ) : (
              <Text dimColor>Manual action required · review the diagnostic and path.</Text>
            )}
          </Box>
        </Box>
      )}
    </Box>
  );
}

function HistoryPage({
  records,
  cursor,
  width,
  split,
  listRows,
  detailOpen,
}: {
  records: OperationRecord[];
  cursor: number;
  width: number;
  split: boolean;
  listRows: number;
  detailOpen: boolean;
}) {
  const window = visibleWindow(records, cursor, listRows);
  const selected = records[cursor];
  const restoreAvailability = selected
    ? historyRestoreAvailability(selected)
    : undefined;
  const statusColor = (status: OperationRecord['status']) =>
    status === 'succeeded'
      ? ('green' as const)
      : status === 'failed'
        ? ('red' as const)
        : status === 'restored'
          ? ('blue' as const)
          : ('yellow' as const);

  return (
    <Box flexDirection={split ? 'row' : 'column'} paddingX={1} gap={1}>
      {(split || !detailOpen) && <Box flexDirection="column" width={split ? Math.floor(width * 0.52) : width - 4}>
        <Text bold>
          Operations <Text dimColor>({records.length})</Text>
        </Text>
        {records.length === 0 ? (
          <Text dimColor>No mutating operations have been recorded.</Text>
        ) : (
          window.items.map((record, localIndex) => {
            const absoluteIndex = window.offset + localIndex;
            const availability = historyRestoreAvailability(record);
            return (
              <Text key={record.id} {...(absoluteIndex === cursor ? {color: 'cyan' as const} : {})}>
                {absoluteIndex === cursor ? '›' : ' '}{' '}
                <Text color={statusColor(record.status)}>● </Text>
                {record.kind.padEnd(8)}{' '}
                {truncate(
                  record.skillNames.join(', '),
                  split ? Math.max(8, Math.floor(width * 0.18)) : Math.max(8, width - 43),
                )}{' '}
                {split ? (
                  <Text dimColor>{new Date(record.startedAt).toLocaleString()}</Text>
                ) : (
                  <Text dimColor>
                    {availability.eligible
                      ? 'v2 · restore ready'
                      : availability.reason === 'legacy-unverified'
                        ? 'legacy · restore unavailable'
                        : availability.reason === 'already-restored'
                          ? 'restored · unavailable'
                          : availability.reason === 'running'
                            ? 'running · unavailable'
                            : 'restore unavailable'}
                  </Text>
                )}
              </Text>
            );
          })
        )}
        {records.length > listRows ? (
          <Text dimColor>{cursor + 1}/{records.length} · use ↑↓ to scroll</Text>
        ) : null}
      </Box>}
      {(split || detailOpen) && selected ? (
        <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1} flexGrow={1}>
          <Text bold color={statusColor(selected.status)}>
            {selected.status.toUpperCase()} · {selected.kind}
          </Text>
          <Text wrap="truncate-middle">
            <Text dimColor>Command  </Text>
            {selected.command}
          </Text>
          <Text>
            <Text dimColor>Scope    </Text>
            {selected.scope ?? 'mixed'}
          </Text>
          <Text>
            <Text dimColor>Exit     </Text>
            {selected.exitCode ?? 'n/a'}
          </Text>
          <Text wrap="truncate-middle">
            <Text dimColor>Snapshot </Text>
            {selected.snapshotId}
          </Text>
          {restoreAvailability && !restoreAvailability.eligible ? (
            <Text color="yellow">{restoreAvailability.message}</Text>
          ) : null}
        </Box>
      ) : null}
    </Box>
  );
}

function ProfilesPage({
  state,
  cursor,
  width,
  split,
  listRows,
  detailOpen,
}: {
  state: ProfileUiState;
  cursor: number;
  width: number;
  split: boolean;
  listRows: number;
  detailOpen: boolean;
}) {
  if (state.status === 'loading') {
    return <Box paddingX={1}><Text color="yellow">Loading skills-profile.json…</Text></Box>;
  }
  if (state.status === 'missing') {
    return (
      <Box paddingX={1} flexDirection="column">
        <Text bold>No project profile</Text>
        <Text wrap="truncate-middle"><Text dimColor>Expected </Text>{state.path}</Text>
        <Text color="magenta">Press p to export the current project desired state.</Text>
      </Box>
    );
  }
  if (state.status === 'error') {
    return (
      <Box paddingX={1} flexDirection="column">
        <Text bold color="red">Invalid project profile</Text>
        <Text>{state.message}</Text>
      </Box>
    );
  }
  const {diff, profile} = state;
  const profileListRows = Math.max(1, listRows - 2);
  const window = visibleWindow(diff.entries, cursor, profileListRows);
  const selected = diff.entries[cursor];
  const stateLabel = profileStateLabel({
    hasDrift: diff.hasDrift,
    hasActionableChanges: diff.hasActionableChanges,
    hasBlockedChanges: diff.hasBlockedChanges,
  });
  const color = (status: ProfileDiffEntry['status']) =>
    status === 'satisfied'
      ? ('green' as const)
      : status === 'extra' || status === 'source-unknown' || status === 'mode-unknown'
        ? ('yellow' as const)
        : ('red' as const);
  return (
    <Box flexDirection="column" paddingX={1}>
      <Box>
        <Text bold color="magenta" wrap="truncate-end">
          {truncate(profile.name, Math.max(12, width - stateLabel.length - 6))}
        </Text>
        <Spacer />
        <Text color={diff.hasDrift ? 'yellow' : 'green'}>
          {stateLabel}
        </Text>
      </Box>
      <Text dimColor wrap="truncate-end">
        ok {diff.summary.satisfied} · missing {diff.summary.missing} · mode{' '}
        {diff.summary.modeMismatch}/{diff.summary.modeUnknown}? · source{' '}
        {diff.summary.sourceMismatch}/{diff.summary.sourceUnknown}? · extra {diff.summary.extra}
      </Text>
      <Box flexDirection={split ? 'row' : 'column'} gap={1} marginTop={1}>
        {(split || !detailOpen) && <Box flexDirection="column" width={split ? Math.floor(width * 0.48) : width - 4}>
          {window.items.length === 0 ? <Text dimColor>Profile has no declarations or drift.</Text> : null}
          {window.items.map((entry, localIndex) => {
            const absoluteIndex = window.offset + localIndex;
            return (
              <Text key={entry.id} {...(absoluteIndex === cursor ? {color: 'cyan' as const} : {})}>
                {absoluteIndex === cursor ? '›' : ' '} <Text color={color(entry.status)}>● </Text>
                {entry.status.padEnd(16)}{' '}
                {truncate(
                  entry.skillName,
                  Math.max(8, (split ? Math.floor(width * 0.48) : width - 4) - 22),
                )}
              </Text>
            );
          })}
          {diff.entries.length > profileListRows ? (
            <Text dimColor>{cursor + 1}/{diff.entries.length} · use ↑↓ to scroll</Text>
          ) : null}
        </Box>}
        {(split || detailOpen) && selected ? (
          <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1} flexGrow={1}>
            <Text bold color={color(selected.status)}>{selected.status.toUpperCase()}</Text>
            <Text wrap="truncate-end">{selected.skillName} · {selected.scope}</Text>
            <Text wrap="truncate-end">{selected.message}</Text>
            {selected.expected?.source ? (
              <Text wrap="truncate-middle"><Text dimColor>Source </Text>{selected.expected.source}</Text>
            ) : null}
          </Box>
        ) : null}
      </Box>
    </Box>
  );
}

function HelpPage() {
  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold color="cyan">Keyboard help</Text>
      <Text><Text bold>Global    </Text>←/→ or h/l page · r rescan · q quit</Text>
      <Text><Text bold>Lists     </Text>↑/↓ or j/k move · Enter/Tab details · Esc back</Text>
      <Text><Text bold>Search    </Text>/ filters Skills</Text>
      <Text><Text bold>Dashboard </Text>i install a Skill</Text>
      <Text><Text bold>Skills    </Text>i install · u update · d remove</Text>
      <Text><Text bold>Doctor    </Text>f open a verified automatic repair</Text>
      <Text><Text bold>Profiles  </Text>p export or preview/apply desired state</Text>
      <Text><Text bold>History   </Text>z restore an eligible operation</Text>
      <Text dimColor>Unavailable actions are hidden from the contextual footer.</Text>
      <Text color="cyan">Press ? or esc to close help.</Text>
    </Box>
  );
}

function Footer({
  state,
  searchMode,
  query,
  actions,
  width,
}: {
  state: InventoryState;
  searchMode: boolean;
  query: string;
  actions: FooterAction[];
  width: number;
}) {
  const status =
    state.status === 'loading'
      ? 'scanning…'
      : state.status === 'error'
        ? 'scan failed'
        : `v${SKILLS_CONSOLE_VERSION}`;
  const shortcuts = formatFooterActions(actions, Math.max(12, width - status.length - 5));
  return (
    <Box marginTop={1} paddingX={1}>
      {searchMode ? (
        <Text wrap="truncate-end">
          <Text color="cyan">/ {query}</Text>
          <Text dimColor> · enter apply · esc clear</Text>
        </Text>
      ) : (
        <Text dimColor>{shortcuts}</Text>
      )}
      <Spacer />
      <Text
        {...(state.status === 'loading'
          ? {color: 'yellow' as const}
          : state.status === 'error'
            ? {color: 'red' as const}
            : {dimColor: true})}
      >
        {status}
      </Text>
    </Box>
  );
}

export function App({initialData, initialPage = 'dashboard'}: AppProps = {}) {
  const {exit} = useApp();
  const {stdout} = useStdout();
  const layout = resolveLayout(stdout.columns, stdout.rows);
  const {width} = layout;
  const [activePageIndex, setActivePageIndex] = useState(() =>
    Math.max(0, pages.findIndex((page) => page.id === initialPage)),
  );
  const [cursor, setCursor] = useState(0);
  const [narrowView, setNarrowView] = useState<'list' | 'detail'>('list');
  const [query, setQuery] = useState('');
  const [searchMode, setSearchMode] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [state, setState] = useState<InventoryState>(() =>
    initialData
      ? {status: 'ready', inventory: initialData.inventory}
      : {status: 'loading'},
  );
  const [wizard, setWizard] = useState<WizardRequest>();
  const [historyRecords, setHistoryRecords] = useState<OperationRecord[]>(
    initialData?.historyRecords ?? [],
  );
  const [restoreRecord, setRestoreRecord] = useState<OperationRecord>();
  const [doctorDiagnostic, setDoctorDiagnostic] = useState<Diagnostic>();
  const [profileState, setProfileState] = useState<ProfileUiState>(
    initialData?.profileState ?? {
      status: 'loading',
      path: defaultProfilePath(process.cwd()),
    },
  );
  const [profileWizard, setProfileWizard] = useState<'export' | 'apply'>();
  const [fixableDiagnosticIds, setFixableDiagnosticIds] = useState<ReadonlySet<string>>(
    initialData?.fixableDiagnosticIds ?? new Set(),
  );
  const activePage = pages[activePageIndex]?.id ?? 'dashboard';

  const refresh = useCallback(async () => {
    setState((previous) => ({
      status: 'loading',
      ...(previous.inventory ? {inventory: previous.inventory} : {}),
    }));
    try {
      const inventory = await buildInventory();
      setState({status: 'ready', inventory});
    } catch (error) {
      setState((previous) => ({
        status: 'error',
        ...(previous.inventory ? {inventory: previous.inventory} : {}),
        message: error instanceof Error ? error.message : 'Unknown inventory error.',
      }));
    }
  }, []);

  useEffect(() => {
    if (initialData) {
      return;
    }
    void refresh();
  }, [initialData, refresh]);

  const inventory = state.inventory;

  useEffect(() => {
    if (!inventory || initialData?.historyRecords) {
      return;
    }
    void listHistoryRecords(resolveDataRoot(inventory.environment.homeDir)).then(setHistoryRecords);
  }, [initialData?.historyRecords, inventory]);

  useEffect(() => {
    if (!inventory || initialData?.profileState) {
      return;
    }
    const path = defaultProfilePath(inventory.environment.projectRoot);
    setProfileState({status: 'loading', path});
    void loadProfile(path)
      .then((profile) => setProfileState({status: 'loaded', path, profile, diff: diffProfile(profile, inventory)}))
      .catch((caught: unknown) => {
        const error = caught as NodeJS.ErrnoException;
        setProfileState(
          error.code === 'ENOENT'
            ? {status: 'missing', path}
            : {status: 'error', path, message: caught instanceof Error ? caught.message : 'Unable to load profile.'},
        );
      });
  }, [initialData?.profileState, inventory]);

  useEffect(() => {
    let active = true;
    if (initialData?.fixableDiagnosticIds) {
      return () => {
        active = false;
      };
    }
    if (!inventory) {
      setFixableDiagnosticIds(new Set());
      return () => {
        active = false;
      };
    }

    setFixableDiagnosticIds(new Set());
    const candidates = inventory.diagnostics.filter(
      (diagnostic) => diagnostic.code === 'name-directory-mismatch',
    );
    void Promise.all(
      candidates.map(async (diagnostic) => ({
        id: diagnostic.id,
        fixable: Boolean(await buildDoctorFixPlan(diagnostic, inventory)),
      })),
    ).then((results) => {
      if (active) {
        setFixableDiagnosticIds(
          new Set(results.filter((result) => result.fixable).map((result) => result.id)),
        );
      }
    });

    return () => {
      active = false;
    };
  }, [initialData?.fixableDiagnosticIds, inventory]);

  const filteredSkills = useMemo(() => {
    if (!inventory) {
      return [];
    }
    const normalized = query.trim().toLowerCase();
    if (!normalized) {
      return inventory.skills;
    }
    return inventory.skills.filter(
      (skill) =>
        skill.name.toLowerCase().includes(normalized) ||
        skill.description.toLowerCase().includes(normalized),
    );
  }, [inventory, query]);

  const itemCount =
    activePage === 'skills'
      ? filteredSkills.length
      : activePage === 'agents'
        ? (inventory?.agents.length ?? 0)
        : activePage === 'doctor'
          ? (inventory?.diagnostics.length ?? 0)
          : activePage === 'history'
            ? historyRecords.length
            : activePage === 'profiles' && profileState.status === 'loaded'
              ? profileState.diff.entries.length
          : 0;

  useEffect(() => {
    setCursor((current) => Math.max(0, Math.min(current, Math.max(0, itemCount - 1))));
  }, [itemCount]);

  useEffect(() => {
    setNarrowView('list');
  }, [activePage, cursor, query]);

  useEffect(() => {
    if (layout.split) {
      setNarrowView('list');
    }
  }, [layout.split]);

  const selectedSkill = activePage === 'skills' ? filteredSkills[cursor] : undefined;
  const selectedAgent = activePage === 'agents' ? inventory?.agents[cursor] : undefined;
  const selectedRecord = activePage === 'history' ? historyRecords[cursor] : undefined;
  const selectedRestoreAvailability = selectedRecord
    ? historyRestoreAvailability(selectedRecord)
    : undefined;
  const selectedDiagnostic =
    activePage === 'doctor' ? inventory?.diagnostics[cursor] : undefined;
  const profileAction =
    activePage === 'profiles'
      ? profileState.status === 'missing'
        ? ('export' as const)
        : profileState.status === 'loaded' && profileState.diff.hasActionableChanges
          ? ('apply' as const)
          : undefined
      : undefined;
  const supportsDetails =
    activePage === 'skills' ||
    activePage === 'agents' ||
    activePage === 'doctor' ||
    activePage === 'profiles' ||
    activePage === 'history';
  const contextualNarrowView = !layout.split && supportsDetails ? narrowView : undefined;
  const footerActions = contextFooterActions({
    page: activePage,
    ready: state.status === 'ready',
    refreshing: state.status === 'loading',
    itemCount,
    hasSelection: Boolean(
      selectedSkill || selectedAgent || selectedRecord || selectedDiagnostic ||
      (activePage === 'profiles' && profileState.status === 'loaded' && profileState.diff.entries[cursor]),
    ),
    selectedSkillMutable: Boolean(selectedSkill?.installations.some((item) => item.mutable)),
    canRestore: Boolean(selectedRestoreAvailability?.eligible),
    canFix: Boolean(selectedDiagnostic && fixableDiagnosticIds.has(selectedDiagnostic.id)),
    ...(profileAction ? {profileAction} : {}),
    helpOpen: showHelp,
    ...(contextualNarrowView ? {narrowView: contextualNarrowView} : {}),
  });
  const hasFooterAction = (key: string) =>
    footerActions.some((footerAction) => footerAction.key === key);

  useInput((input, key) => {
    if (showHelp) {
      if (input === '?' || key.escape) {
        setShowHelp(false);
      } else if (input === 'q') {
        exit();
      }
      return;
    }
    if (searchMode) {
      if (key.escape) {
        setQuery('');
        setSearchMode(false);
      } else if (key.return) {
        setSearchMode(false);
      } else if (key.backspace || key.delete) {
        setQuery((value) => value.slice(0, -1));
      } else if (input && !key.ctrl && !key.meta) {
        setQuery((value) => `${value}${input}`);
      }
      return;
    }

    if (input === '?') {
      setShowHelp(true);
      return;
    }
    if (input === 'q') {
      exit();
      return;
    }
    if ((key.return || key.tab) && hasFooterAction('enter')) {
      setNarrowView('detail');
      return;
    }
    if (key.escape && hasFooterAction('esc')) {
      setNarrowView('list');
      return;
    }
    if (input === '/' && hasFooterAction('/')) {
      setSearchMode(true);
      return;
    }
    if (input === 'r' && hasFooterAction('r')) {
      void refresh();
      return;
    }
    if (input === 'i' && hasFooterAction('i')) {
      setWizard({kind: 'install'});
      return;
    }
    if ((input === 'u' || input === 'd') && hasFooterAction('u/d')) {
      if (selectedSkill?.installations.some((item) => item.mutable)) {
        setWizard({kind: input === 'u' ? 'update' : 'remove', skill: selectedSkill});
      }
      return;
    }
    if (input === 'z' && hasFooterAction('z')) {
      if (selectedRecord && selectedRestoreAvailability?.eligible) {
        setRestoreRecord(selectedRecord);
      }
      return;
    }
    if (input === 'f' && hasFooterAction('f')) {
      if (selectedDiagnostic && fixableDiagnosticIds.has(selectedDiagnostic.id)) {
        setDoctorDiagnostic(selectedDiagnostic);
      }
      return;
    }
    if (input === 'p' && hasFooterAction('p')) {
      if (profileState.status === 'missing') {
        setProfileWizard('export');
      } else if (profileState.status === 'loaded') {
        setProfileWizard('apply');
      }
      return;
    }
    if (key.rightArrow || input === 'l') {
      setActivePageIndex((index) => (index + 1) % pages.length);
      setCursor(0);
      setNarrowView('list');
      return;
    }
    if (key.leftArrow || input === 'h') {
      setActivePageIndex((index) => (index - 1 + pages.length) % pages.length);
      setCursor(0);
      setNarrowView('list');
      return;
    }
    if ((key.downArrow || input === 'j') && hasFooterAction('\u2191\u2193')) {
      setCursor((current) => Math.min(Math.max(0, itemCount - 1), current + 1));
      return;
    }
    if ((key.upArrow || input === 'k') && hasFooterAction('\u2191\u2193')) {
      setCursor((current) => Math.max(0, current - 1));
    }
  }, {isActive: !wizard && !restoreRecord && !doctorDiagnostic && !profileWizard});

  if (!inventory) {
    return (
      <Box flexDirection="column" padding={1}>
        <Text bold color="cyan">
          SKILLS CONSOLE
        </Text>
        {state.status === 'error' ? (
          <Text color="red">Unable to scan skills: {state.message}</Text>
        ) : (
          <Text color="yellow">Scanning local Agent Skills…</Text>
        )}
        <Text dimColor>q quit</Text>
      </Box>
    );
  }

  if (wizard) {
    return (
      <Box flexDirection="column">
        <Header activePage={activePage} inventory={inventory} width={width} />
        <Box marginTop={1}>
          <OperationWizard
            request={wizard}
            inventory={inventory}
            onClose={() => setWizard(undefined)}
            onInventory={(updatedInventory) => setState({status: 'ready', inventory: updatedInventory})}
          />
        </Box>
      </Box>
    );
  }

  if (restoreRecord) {
    return (
      <Box flexDirection="column">
        <Header activePage="history" inventory={inventory} width={width} />
        <Box marginTop={1}>
          <RestoreWizard
            record={restoreRecord}
            inventory={inventory}
            onClose={() => setRestoreRecord(undefined)}
            onInventory={(updatedInventory) => setState({status: 'ready', inventory: updatedInventory})}
            onRestored={(updatedRecord) =>
              setHistoryRecords((records) =>
                records.map((record) => (record.id === updatedRecord.id ? updatedRecord : record)),
              )
            }
          />
        </Box>
      </Box>
    );
  }

  if (doctorDiagnostic) {
    return (
      <Box flexDirection="column">
        <Header activePage="doctor" inventory={inventory} width={width} />
        <Box marginTop={1}>
          <DoctorFixWizard
            diagnostic={doctorDiagnostic}
            inventory={inventory}
            onClose={() => setDoctorDiagnostic(undefined)}
            onInventory={(updatedInventory) => setState({status: 'ready', inventory: updatedInventory})}
            onRecord={(record) =>
              setHistoryRecords((records) => [record, ...records.filter((item) => item.id !== record.id)])
            }
          />
        </Box>
      </Box>
    );
  }

  if (profileWizard && (profileState.status === 'missing' || profileState.status === 'loaded')) {
    return (
      <Box flexDirection="column">
        <Header activePage="profiles" inventory={inventory} width={width} />
        <Box marginTop={1}>
          <ProfileWizard
            action={profileWizard}
            path={profileState.path}
            inventory={inventory}
            {...(profileState.status === 'loaded'
              ? {profile: profileState.profile, diff: profileState.diff}
              : {})}
            onClose={() => setProfileWizard(undefined)}
            onInventory={(updatedInventory) => setState({status: 'ready', inventory: updatedInventory})}
            onProfile={(profile, profileDiff) =>
              setProfileState({
                status: 'loaded',
                path: profileState.path,
                profile,
                diff: profileDiff,
              })
            }
          />
        </Box>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" height={layout.height}>
      <Header activePage={activePage} inventory={inventory} width={width} />
      <Box marginTop={1} flexDirection="column" height={layout.contentRows}>
        {showHelp ? (
          <HelpPage />
        ) : activePage === 'dashboard' ? (
          <DashboardPage
            inventory={inventory}
            width={width}
            compact={layout.compact}
            diagnosticRows={layout.dashboardDiagnosticRows}
          />
        ) : null}
        {!showHelp && activePage === 'skills' && (
          <SkillsPage
            inventory={inventory}
            skills={filteredSkills}
            cursor={cursor}
            width={width}
            split={layout.split}
            listRows={layout.listRows}
            detailOpen={narrowView === 'detail'}
          />
        )}
        {!showHelp && activePage === 'agents' && (
          <AgentsPage
            agents={inventory.agents}
            cursor={cursor}
            width={width}
            split={layout.split}
            listRows={layout.listRows}
            detailOpen={narrowView === 'detail'}
          />
        )}
        {!showHelp && activePage === 'doctor' && (
          <DoctorPage
            diagnostics={inventory.diagnostics}
            cursor={cursor}
            width={width}
            split={layout.split}
            listRows={layout.listRows}
            inventory={inventory}
            fixableDiagnosticIds={fixableDiagnosticIds}
            detailOpen={narrowView === 'detail'}
          />
        )}
        {!showHelp && activePage === 'history' && (
          <HistoryPage
            records={historyRecords}
            cursor={cursor}
            width={width}
            split={layout.split}
            listRows={layout.listRows}
            detailOpen={narrowView === 'detail'}
          />
        )}
        {!showHelp && activePage === 'profiles' && (
          <ProfilesPage
            state={profileState}
            cursor={cursor}
            width={width}
            split={layout.split}
            listRows={layout.listRows}
            detailOpen={narrowView === 'detail'}
          />
        )}
      </Box>
      <Footer
        state={state}
        searchMode={searchMode}
        query={query}
        actions={footerActions}
        width={width}
      />
    </Box>
  );
}
