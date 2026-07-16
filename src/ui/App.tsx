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

type PageId = 'dashboard' | 'skills' | 'agents' | 'doctor' | 'profiles' | 'history';

type InventoryState =
  | {status: 'loading'; inventory?: Inventory}
  | {status: 'ready'; inventory: Inventory}
  | {status: 'error'; inventory?: Inventory; message: string};

type ProfileUiState =
  | {status: 'loading'; path: string}
  | {status: 'missing'; path: string}
  | {status: 'loaded'; path: string; profile: SkillsProfile; diff: ProfileDiff}
  | {status: 'error'; path: string; message: string};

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

function visibleWindow<T>(items: T[], cursor: number, size: number): {items: T[]; offset: number} {
  const offset = Math.max(0, Math.min(cursor - Math.floor(size / 2), items.length - size));
  return {items: items.slice(offset, offset + size), offset};
}

function Header({activePage, inventory}: {activePage: PageId; inventory: Inventory}) {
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
          {truncate(compactPath(inventory.environment.projectRoot, inventory.environment.homeDir), 42)}
        </Text>
        <Spacer />
        <Text color={inventory.stats.errorCount > 0 ? 'red' : 'green'}>
          {inventory.stats.errorCount > 0 ? `${inventory.stats.errorCount} errors` : 'healthy'}
        </Text>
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

function DashboardPage({inventory, width}: {inventory: Inventory; width: number}) {
  const {stats, environment} = inventory;
  const vertical = width < 90;

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box flexDirection={vertical ? 'column' : 'row'} gap={vertical ? 0 : 1}>
        <Stat label="Skills" value={stats.skillCount} color="cyan" />
        <Stat label="Installations" value={stats.installationCount} />
        <Stat label="Agents" value={stats.detectedAgentCount} />
        <Stat label="Warnings" value={stats.warningCount} color="yellow" />
        <Stat label="Errors" value={stats.errorCount} color="red" />
      </Box>

      <Box flexDirection="column" marginTop={1}>
        <Text bold>Environment</Text>
        <Text>
          <Text dimColor>Project  </Text>
          {compactPath(environment.projectRoot, environment.homeDir)}
        </Text>
        <Text>
          <Text dimColor>Runtime  </Text>
          {environment.nodeVersion} · npx {environment.npxAvailable ? 'available' : 'missing'} ·{' '}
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
          inventory.diagnostics.slice(0, 6).map((item) => (
            <Text key={item.id} color={severityColor(item.severity)}>
              {item.severity === 'error' ? '×' : item.severity === 'warning' ? '!' : 'i'}{' '}
              {truncate(item.message, Math.max(30, width - 7))}
            </Text>
          ))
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
}: {
  inventory: Inventory;
  skills: SkillGroup[];
  cursor: number;
  width: number;
}) {
  const selected = skills[cursor];
  const listSize = 14;
  const window = visibleWindow(skills, cursor, listSize);
  const split = width >= 100;
  const listWidth = split ? Math.floor(width * 0.43) : width - 4;

  return (
    <Box flexDirection={split ? 'row' : 'column'} paddingX={1} gap={1}>
      <Box flexDirection="column" width={listWidth}>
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
        {skills.length > listSize && (
          <Text dimColor>
            {cursor + 1}/{skills.length} · use ↑↓ to scroll
          </Text>
        )}
      </Box>

      {selected && (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor="gray"
          paddingX={1}
          flexGrow={1}
          marginTop={split ? 0 : 1}
        >
          <Text bold color="cyan">
            {selected.name}
          </Text>
          <Text wrap="truncate-end">{selected.description}</Text>
          <Text>
            <Text dimColor>Agents  </Text>
            {selected.agentIds.join(', ')}
          </Text>
          <Text>
            <Text dimColor>Scopes  </Text>
            {selected.scopes.join(', ')}
          </Text>
          <Text>
            <Text dimColor>Copies  </Text>
            {selected.installations.length}
          </Text>
          <Text wrap="truncate-middle">
            <Text dimColor>Source  </Text>
            {selected.installations.find((item) => item.isEffective)?.source ?? 'unknown / unmanaged'}
          </Text>
          <Box flexDirection="column" marginTop={1}>
            {selected.installations.slice(0, 5).map((installation) => (
              <Text key={installation.id} wrap="truncate-middle">
                <Text color={installation.isEffective ? 'green' : 'gray'}>
                  {installation.isEffective ? '●' : '○'}{' '}
                </Text>
                <Text dimColor>{installation.scope.padEnd(7)} </Text>
                {compactPath(installation.path, inventory.environment.homeDir)}
                {installation.rootKind === 'plugin-cache' ? <Text color="yellow"> [managed]</Text> : null}
              </Text>
            ))}
          </Box>
        </Box>
      )}
    </Box>
  );
}

function AgentsPage({agents, cursor, width}: {agents: AgentHost[]; cursor: number; width: number}) {
  const window = visibleWindow(agents, cursor, 14);
  const selected = agents[cursor];
  const split = width >= 100;

  return (
    <Box flexDirection={split ? 'row' : 'column'} paddingX={1} gap={1}>
      <Box flexDirection="column" width={split ? 38 : width - 4}>
        <Text bold>Known agents</Text>
        {window.items.map((agent, localIndex) => {
          const absoluteIndex = window.offset + localIndex;
          return (
            <Text key={agent.id} {...(absoluteIndex === cursor ? {color: 'cyan' as const} : {})}>
              {absoluteIndex === cursor ? '›' : ' '} {agent.detected ? '●' : '○'}{' '}
              {agent.displayName.padEnd(20)} <Text dimColor>{agent.roots.length} roots</Text>
            </Text>
          );
        })}
      </Box>
      {selected && (
        <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1} flexGrow={1}>
          <Text bold {...(selected.detected ? {color: 'green' as const} : {})}>
            {selected.displayName} · {selected.detected ? 'detected' : 'not detected'}
          </Text>
          {selected.detectionReasons.map((reason) => (
            <Text key={reason} dimColor>
              {reason}
            </Text>
          ))}
          <Box flexDirection="column" marginTop={1}>
            {selected.roots.length === 0 ? (
              <Text dimColor>No active skill roots.</Text>
            ) : (
              selected.roots.map((root) => (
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

function DoctorPage({diagnostics, cursor, width}: {diagnostics: Diagnostic[]; cursor: number; width: number}) {
  const window = visibleWindow(diagnostics, cursor, 14);
  const selected = diagnostics[cursor];
  const split = width >= 100;

  return (
    <Box flexDirection={split ? 'row' : 'column'} paddingX={1} gap={1}>
      <Box flexDirection="column" width={split ? Math.floor(width * 0.54) : width - 4}>
        <Text bold>
          Diagnostics <Text dimColor>({diagnostics.length})</Text>
        </Text>
        {diagnostics.length === 0 ? (
          <Text color="green">✓ No problems detected.</Text>
        ) : (
          window.items.map((item, localIndex) => {
            const absoluteIndex = window.offset + localIndex;
            return (
              <Text key={item.id} {...(absoluteIndex === cursor ? {color: 'cyan' as const} : {})}>
                {absoluteIndex === cursor ? '›' : ' '}{' '}
                <Text color={severityColor(item.severity)}>
                  {item.severity === 'error' ? '×' : item.severity === 'warning' ? '!' : 'i'}{' '}
                </Text>
                {truncate(item.message, Math.max(22, (split ? Math.floor(width * 0.54) : width) - 8))}
              </Text>
            );
          })
        )}
      </Box>
      {selected && (
        <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1} flexGrow={1}>
          <Text bold color={severityColor(selected.severity)}>
            {selected.severity.toUpperCase()} · {selected.code}
          </Text>
          <Text>{selected.message}</Text>
          {selected.skillName && (
            <Text>
              <Text dimColor>Skill  </Text>
              {selected.skillName}
            </Text>
          )}
          {selected.path && (
            <Text wrap="wrap">
              <Text dimColor>Path   </Text>
              {selected.path}
            </Text>
          )}
          <Box marginTop={1}>
            <Text color="yellow">Press f to check for a reversible automatic repair.</Text>
          </Box>
        </Box>
      )}
    </Box>
  );
}

function HistoryPage({records, cursor, width}: {records: OperationRecord[]; cursor: number; width: number}) {
  const window = visibleWindow(records, cursor, 14);
  const selected = records[cursor];
  const split = width >= 100;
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
      <Box flexDirection="column" width={split ? Math.floor(width * 0.52) : width - 4}>
        <Text bold>
          Operations <Text dimColor>({records.length})</Text>
        </Text>
        {records.length === 0 ? (
          <Text dimColor>No mutating operations have been recorded.</Text>
        ) : (
          window.items.map((record, localIndex) => {
            const absoluteIndex = window.offset + localIndex;
            return (
              <Text key={record.id} {...(absoluteIndex === cursor ? {color: 'cyan' as const} : {})}>
                {absoluteIndex === cursor ? '›' : ' '}{' '}
                <Text color={statusColor(record.status)}>● </Text>
                {record.kind.padEnd(8)} {record.skillNames.join(', ')}{' '}
                <Text dimColor>{new Date(record.startedAt).toLocaleString()}</Text>
              </Text>
            );
          })
        )}
      </Box>
      {selected ? (
        <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1} flexGrow={1}>
          <Text bold color={statusColor(selected.status)}>
            {selected.status.toUpperCase()} · {selected.kind}
          </Text>
          <Text wrap="wrap">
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
          {selected.status !== 'running' && selected.status !== 'restored' ? (
            <Text color="yellow">Press z to restore this operation.</Text>
          ) : null}
        </Box>
      ) : null}
    </Box>
  );
}

function ProfilesPage({state, cursor, width}: {state: ProfileUiState; cursor: number; width: number}) {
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
  const window = visibleWindow(diff.entries, cursor, 14);
  const selected = diff.entries[cursor];
  const split = width >= 100;
  const color = (status: ProfileDiffEntry['status']) =>
    status === 'satisfied'
      ? ('green' as const)
      : status === 'extra' || status === 'source-unknown'
        ? ('yellow' as const)
        : ('red' as const);
  return (
    <Box flexDirection="column" paddingX={1}>
      <Box>
        <Text bold color="magenta">{profile.name}</Text>
        <Text dimColor>
          {' '}· ok {diff.summary.satisfied} · missing {diff.summary.missing} · mismatch{' '}
          {diff.summary.sourceMismatch} · extra {diff.summary.extra}
        </Text>
        <Spacer />
        <Text color={diff.hasChanges ? 'yellow' : 'green'}>
          {diff.hasChanges ? 'drift detected' : 'desired state satisfied'}
        </Text>
      </Box>
      <Box flexDirection={split ? 'row' : 'column'} gap={1} marginTop={1}>
        <Box flexDirection="column" width={split ? Math.floor(width * 0.48) : width - 4}>
          {window.items.length === 0 ? <Text dimColor>Profile has no declarations or drift.</Text> : null}
          {window.items.map((entry, localIndex) => {
            const absoluteIndex = window.offset + localIndex;
            return (
              <Text key={entry.id} {...(absoluteIndex === cursor ? {color: 'cyan' as const} : {})}>
                {absoluteIndex === cursor ? '›' : ' '} <Text color={color(entry.status)}>● </Text>
                {entry.status.padEnd(16)} {entry.skillName}
              </Text>
            );
          })}
        </Box>
        {selected ? (
          <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1} flexGrow={1}>
            <Text bold color={color(selected.status)}>{selected.status.toUpperCase()}</Text>
            <Text>{selected.skillName} · {selected.scope}</Text>
            <Text wrap="wrap">{selected.message}</Text>
            {selected.expected?.source ? (
              <Text wrap="truncate-middle"><Text dimColor>Source </Text>{selected.expected.source}</Text>
            ) : null}
          </Box>
        ) : null}
      </Box>
      <Text color="magenta">Press p to preview and apply this profile.</Text>
    </Box>
  );
}

function Footer({
  state,
  searchMode,
  query,
}: {
  state: InventoryState;
  searchMode: boolean;
  query: string;
}) {
  return (
    <Box marginTop={1} paddingX={1}>
      {searchMode ? (
        <>
          <Text color="cyan">/ {query}</Text>
          <Text inverse> </Text>
          <Text dimColor> enter apply · esc clear</Text>
        </>
      ) : (
        <Text>
          <Text inverse> ←→ </Text>
          <Text dimColor> page </Text>
          <Text inverse> ↑↓ </Text>
          <Text dimColor> move </Text>
          <Text inverse> / </Text>
          <Text dimColor> search </Text>
          <Text inverse> r </Text>
          <Text dimColor> refresh </Text>
          <Text inverse> i </Text>
          <Text dimColor> install </Text>
          <Text inverse> u/d </Text>
          <Text dimColor> update/remove </Text>
          <Text inverse> z </Text>
          <Text dimColor> restore </Text>
          <Text inverse> f </Text>
          <Text dimColor> doctor fix </Text>
          <Text inverse> p </Text>
          <Text dimColor> profile </Text>
          <Text inverse> q </Text>
          <Text dimColor> quit</Text>
        </Text>
      )}
      <Spacer />
      {state.status === 'loading' && <Text color="yellow">scanning…</Text>}
      {state.status === 'error' && <Text color="red">scan failed</Text>}
      {state.status === 'ready' && <Text dimColor>v{SKILLS_CONSOLE_VERSION}</Text>}
    </Box>
  );
}

export function App() {
  const {exit} = useApp();
  const {stdout} = useStdout();
  const width = stdout.columns ?? 120;
  const [activePageIndex, setActivePageIndex] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [query, setQuery] = useState('');
  const [searchMode, setSearchMode] = useState(false);
  const [state, setState] = useState<InventoryState>({status: 'loading'});
  const [wizard, setWizard] = useState<WizardRequest>();
  const [historyRecords, setHistoryRecords] = useState<OperationRecord[]>([]);
  const [restoreRecord, setRestoreRecord] = useState<OperationRecord>();
  const [doctorDiagnostic, setDoctorDiagnostic] = useState<Diagnostic>();
  const [profileState, setProfileState] = useState<ProfileUiState>({
    status: 'loading',
    path: defaultProfilePath(process.cwd()),
  });
  const [profileWizard, setProfileWizard] = useState<'export' | 'apply'>();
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
    void refresh();
  }, [refresh]);

  const inventory = state.inventory;

  useEffect(() => {
    if (!inventory) {
      return;
    }
    void listHistoryRecords(resolveDataRoot(inventory.environment.homeDir)).then(setHistoryRecords);
  }, [inventory]);

  useEffect(() => {
    if (!inventory) {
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
  }, [inventory]);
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

  useInput((input, key) => {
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

    if (input === 'q') {
      exit();
      return;
    }
    if (input === '/') {
      setSearchMode(true);
      if (activePage !== 'skills') {
        setActivePageIndex(pages.findIndex((page) => page.id === 'skills'));
        setCursor(0);
      }
      return;
    }
    if (input === 'r') {
      void refresh();
      return;
    }
    if (input === 'i') {
      setWizard({kind: 'install'});
      return;
    }
    if ((input === 'u' || input === 'd') && activePage === 'skills') {
      const selectedSkill = filteredSkills[cursor];
      if (selectedSkill) {
        setWizard({kind: input === 'u' ? 'update' : 'remove', skill: selectedSkill});
      }
      return;
    }
    if (input === 'z' && activePage === 'history') {
      const selectedRecord = historyRecords[cursor];
      if (selectedRecord && selectedRecord.status !== 'running' && selectedRecord.status !== 'restored') {
        setRestoreRecord(selectedRecord);
      }
      return;
    }
    if (input === 'f' && activePage === 'doctor') {
      const selectedDiagnostic = inventory?.diagnostics[cursor];
      if (selectedDiagnostic) {
        setDoctorDiagnostic(selectedDiagnostic);
      }
      return;
    }
    if (input === 'p' && activePage === 'profiles') {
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
      return;
    }
    if (key.leftArrow || input === 'h') {
      setActivePageIndex((index) => (index - 1 + pages.length) % pages.length);
      setCursor(0);
      return;
    }
    if (key.downArrow || input === 'j') {
      setCursor((current) => Math.min(Math.max(0, itemCount - 1), current + 1));
      return;
    }
    if (key.upArrow || input === 'k') {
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
        <Header activePage={activePage} inventory={inventory} />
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
        <Header activePage="history" inventory={inventory} />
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
        <Header activePage="doctor" inventory={inventory} />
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
        <Header activePage="profiles" inventory={inventory} />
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
    <Box flexDirection="column">
      <Header activePage={activePage} inventory={inventory} />
      <Box marginTop={1} flexDirection="column">
        {activePage === 'dashboard' && <DashboardPage inventory={inventory} width={width} />}
        {activePage === 'skills' && (
          <SkillsPage
            inventory={inventory}
            skills={filteredSkills}
            cursor={cursor}
            width={width}
          />
        )}
        {activePage === 'agents' && (
          <AgentsPage agents={inventory.agents} cursor={cursor} width={width} />
        )}
        {activePage === 'doctor' && (
          <DoctorPage diagnostics={inventory.diagnostics} cursor={cursor} width={width} />
        )}
        {activePage === 'history' && (
          <HistoryPage records={historyRecords} cursor={cursor} width={width} />
        )}
        {activePage === 'profiles' && (
          <ProfilesPage state={profileState} cursor={cursor} width={width} />
        )}
      </Box>
      <Footer state={state} searchMode={searchMode} query={query} />
    </Box>
  );
}
