import React, {useMemo, useRef, useState} from 'react';
import {Box, Spacer, Text, useInput} from 'ink';

import {
  buildInstallPlan,
  buildRemovePlan,
  buildSourcePreviewPlan,
  buildUpdatePlan,
  TESTED_SKILLS_VERSION,
} from '../adapters/skills-cli/command-builder.js';
import {stripAnsi} from '../adapters/skills-cli/source-parser.js';
import type {
  CommandOutput,
  SkillsCommandPlan,
  SourceSkill,
} from '../adapters/skills-cli/types.js';
import {
  executeOperation,
  previewSkillSource,
  type OperationResult,
} from '../application/skill-operations.js';
import {resolveUpdateConfiguration} from '../application/update-planning.js';
import type {Inventory, Scope, SkillGroup} from '../domain/types.js';
import {redactSensitiveText} from '../platform/redaction.js';

export type WizardRequest =
  | {kind: 'install'}
  | {kind: 'update'; skill: SkillGroup}
  | {kind: 'remove'; skill: SkillGroup};

type Step =
  | 'source'
  | 'previewing'
  | 'skills'
  | 'agents'
  | 'scope'
  | 'mode'
  | 'confirm'
  | 'executing'
  | 'result'
  | 'error';

interface OperationWizardProps {
  request: WizardRequest;
  inventory: Inventory;
  onClose: () => void;
  onInventory: (inventory: Inventory) => void;
}

function visibleWindow<T>(items: T[], cursor: number, size: number): {items: T[]; offset: number} {
  const offset = Math.max(0, Math.min(cursor - Math.floor(size / 2), items.length - size));
  return {items: items.slice(offset, offset + size), offset};
}

function toggleSelection(current: Set<string>, value: string): Set<string> {
  const next = new Set(current);
  if (next.has(value)) {
    next.delete(value);
  } else {
    next.add(value);
  }
  return next;
}

function selectionList(
  items: Array<{id: string; label: string; description?: string}>,
  selected: Set<string>,
  cursor: number,
) {
  const window = visibleWindow(items, cursor, 10);
  return (
    <Box flexDirection="column">
      {window.items.map((item, localIndex) => {
        const absoluteIndex = window.offset + localIndex;
        return (
          <Box key={item.id}>
            <Text {...(absoluteIndex === cursor ? {color: 'cyan' as const} : {})}>
              {absoluteIndex === cursor ? '›' : ' '}{' '}
            </Text>
            <Text color={selected.has(item.id) ? 'green' : 'gray'}>
              {selected.has(item.id) ? '◉' : '○'}{' '}
            </Text>
            <Text bold={absoluteIndex === cursor}>{item.label}</Text>
            {item.description ? <Text dimColor> — {item.description}</Text> : null}
          </Box>
        );
      })}
      {items.length > 10 ? (
        <Text dimColor>
          {cursor + 1}/{items.length}
        </Text>
      ) : null}
    </Box>
  );
}

function titleFor(request: WizardRequest): string {
  if (request.kind === 'install') {
    return 'Install Skills';
  }
  return `${request.kind === 'update' ? 'Update' : 'Remove'} ${request.skill.name}`;
}

export function OperationWizard({
  request,
  inventory,
  onClose,
  onInventory,
}: OperationWizardProps) {
  const mutableInstallations =
    request.kind === 'install' ? [] : request.skill.installations.filter((item) => item.mutable);
  const availableScopes: Scope[] =
    request.kind === 'install'
      ? ['project', 'user']
      : [...new Set(mutableInstallations.map((item) => item.scope))];
  const initialScope = availableScopes[0] ?? 'project';
  let updateConfigurationError: string | undefined;
  if (request.kind === 'update' && mutableInstallations.length > 0) {
    try {
      resolveUpdateConfiguration(
        request.skill.name,
        initialScope,
        mutableInstallations,
        inventory.environment,
      );
    } catch (caught) {
      updateConfigurationError =
        caught instanceof Error ? caught.message : 'Unable to build a controlled update.';
    }
  }
  const initialError =
    request.kind !== 'install' && mutableInstallations.length === 0
      ? 'This Skill is managed by Codex system/plugin storage and is read-only in Skills Console.'
      : updateConfigurationError;
  const [step, setStep] = useState<Step>(
    initialError ? 'error' : request.kind === 'install' ? 'source' : 'scope',
  );
  const [source, setSource] = useState('');
  const [sourceSkills, setSourceSkills] = useState<SourceSkill[]>([]);
  const [selectedSkills, setSelectedSkills] = useState(new Set<string>());
  const [selectedAgents, setSelectedAgents] = useState(new Set<string>());
  const [scope, setScope] = useState<Scope>(initialScope);
  const [mode, setMode] = useState<'symlink' | 'copy'>('symlink');
  const [cursor, setCursor] = useState(0);
  const [logs, setLogs] = useState<string[]>([]);
  const [error, setError] = useState(initialError ?? '');
  const [result, setResult] = useState<OperationResult>();
  const abortController = useRef<AbortController | undefined>(undefined);

  const detectedAgents = inventory.agents
    .filter((agent) => agent.detected)
    .map((agent) => ({id: agent.id, label: agent.displayName}));
  const removableAgents = useMemo(() => {
    if (request.kind !== 'remove') {
      return detectedAgents;
    }
    const agentIds = new Set(
      mutableInstallations
        .filter((installation) => installation.scope === scope)
        .flatMap((installation) => installation.agentIds),
    );
    return inventory.agents
      .filter((agent) => agentIds.has(agent.id))
      .map((agent) => ({id: agent.id, label: agent.displayName}));
  }, [detectedAgents, inventory.agents, mutableInstallations, request.kind, scope]);
  const selectableAgents = request.kind === 'remove' ? removableAgents : detectedAgents;
  const skillItems = sourceSkills.map((skill) => ({
    id: skill.name,
    label: skill.name,
    description: skill.description,
  }));

  const appendOutput = (output: CommandOutput) => {
    const cleaned = redactSensitiveText(stripAnsi(output.text))
      .split(/\r?\n/)
      .map((line) => line.replace(/^[│◇●└]\s*/, '').trimEnd())
      .filter((line) => line.trim());
    if (cleaned.length > 0) {
      setLogs((current) => [...current, ...cleaned].slice(-12));
    }
  };

  const plannedCommand = useMemo<SkillsCommandPlan | undefined>(() => {
    try {
      if (step !== 'confirm' && step !== 'executing' && step !== 'result') {
        return undefined;
      }
      if (request.kind === 'install') {
        return buildInstallPlan({
          source,
          skillNames: [...selectedSkills],
          agentIds: [...selectedAgents],
          scope,
          mode,
          cwd: inventory.environment.projectRoot,
        });
      }
      if (request.kind === 'update') {
        const configuration = resolveUpdateConfiguration(
          request.skill.name,
          scope,
          mutableInstallations,
          inventory.environment,
        );
        return buildUpdatePlan({
          source: configuration.source,
          skillNames: [request.skill.name],
          agentIds: configuration.agentIds,
          scope,
          mode: configuration.mode,
          cwd: inventory.environment.projectRoot,
        });
      }
      return buildRemovePlan({
        skillNames: [request.skill.name],
        agentIds: [...selectedAgents],
        scope,
        cwd: inventory.environment.projectRoot,
      });
    } catch {
      return undefined;
    }
  }, [
    inventory.environment.projectRoot,
    inventory.environment,
    mode,
    mutableInstallations,
    request,
    scope,
    selectedAgents,
    selectedSkills,
    source,
    step,
  ]);

  const previewSource = async () => {
    setStep('previewing');
    setLogs([]);
    setError('');
    const controller = new AbortController();
    abortController.current = controller;
    try {
      const plan = buildSourcePreviewPlan(source, inventory.environment.projectRoot);
      const preview = await previewSkillSource(plan, {
        signal: controller.signal,
        onOutput: appendOutput,
      });
      if (preview.execution.exitCode !== 0) {
        throw new Error(`Source preview exited with code ${preview.execution.exitCode}.`);
      }
      if (preview.skills.length === 0) {
        throw new Error('No parseable Skills were returned by the source preview.');
      }
      setSourceSkills(preview.skills);
      setSelectedSkills(new Set());
      setCursor(0);
      setStep('skills');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Unable to preview source.');
      setStep('error');
    } finally {
      abortController.current = undefined;
    }
  };

  const execute = async () => {
    if (!plannedCommand) {
      setError('Unable to build a safe command plan.');
      setStep('error');
      return;
    }
    setStep('executing');
    setLogs([]);
    const controller = new AbortController();
    abortController.current = controller;
    try {
      const operationResult = await executeOperation(plannedCommand, {
        signal: controller.signal,
        onOutput: appendOutput,
        homeDir: inventory.environment.homeDir,
        inventoryBefore: inventory,
      });
      setResult(operationResult);
      onInventory(operationResult.inventory);
      setStep('result');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Operation failed.');
      setStep('error');
    } finally {
      abortController.current = undefined;
    }
  };

  const currentItems =
    step === 'skills'
      ? skillItems
      : step === 'agents'
        ? selectableAgents
        : step === 'scope'
          ? availableScopes.map((value) => ({id: value, label: value === 'project' ? 'Current project' : 'User / global'}))
          : step === 'mode'
            ? [
                {id: 'symlink', label: 'Symlink', description: 'Single source of truth (recommended)'},
                {id: 'copy', label: 'Copy', description: 'Independent physical files'},
              ]
            : [];

  useInput((input, key) => {
    if (step === 'previewing' || step === 'executing') {
      if (key.ctrl && input === 'c') {
        abortController.current?.abort();
      }
      return;
    }
    if (step === 'result' || step === 'error') {
      if (key.return || key.escape || input === 'q') {
        onClose();
      }
      return;
    }
    if (key.escape) {
      onClose();
      return;
    }
    if (step === 'source') {
      if (key.return) {
        if (source.trim()) {
          void previewSource();
        }
      } else if (key.backspace || key.delete) {
        setSource((current) => current.slice(0, -1));
      } else if (input && !key.ctrl && !key.meta) {
        setSource((current) => `${current}${input}`);
      }
      return;
    }
    if (step === 'confirm') {
      if (input.toLowerCase() === 'y') {
        void execute();
      }
      return;
    }
    if (key.downArrow || input === 'j') {
      setCursor((current) => Math.min(Math.max(0, currentItems.length - 1), current + 1));
      return;
    }
    if (key.upArrow || input === 'k') {
      setCursor((current) => Math.max(0, current - 1));
      return;
    }
    if (step === 'skills' || step === 'agents') {
      const item = currentItems[cursor];
      const selected = step === 'skills' ? selectedSkills : selectedAgents;
      const setSelected = step === 'skills' ? setSelectedSkills : setSelectedAgents;
      if (input === ' ' && item) {
        setSelected(toggleSelection(selected, item.id));
      } else if (input === 'a') {
        setSelected(
          selected.size === currentItems.length
            ? new Set()
            : new Set(currentItems.map((candidate) => candidate.id)),
        );
      } else if (key.return && selected.size > 0) {
        setCursor(0);
        if (step === 'skills') {
          setStep('agents');
        } else if (request.kind === 'install') {
          setStep('scope');
        } else {
          setStep('confirm');
        }
      }
      return;
    }
    if (step === 'scope') {
      const item = currentItems[cursor];
      if (key.return && item) {
        setScope(item.id as Scope);
        setCursor(0);
        if (request.kind === 'install') {
          setStep('mode');
        } else if (request.kind === 'remove') {
          setSelectedAgents(new Set());
          setStep('agents');
        } else {
          try {
            resolveUpdateConfiguration(
              request.skill.name,
              item.id as Scope,
              mutableInstallations,
              inventory.environment,
            );
            setStep('confirm');
          } catch (caught) {
            setError(
              caught instanceof Error
                ? caught.message
                : 'Unable to build a controlled update.',
            );
            setStep('error');
          }
        }
      }
      return;
    }
    if (step === 'mode') {
      const item = currentItems[cursor];
      if (key.return && item) {
        setMode(item.id as 'symlink' | 'copy');
        setStep('confirm');
      }
    }
  });

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box borderStyle="round" borderColor="cyan" paddingX={1} flexDirection="column">
        <Box>
          <Text bold color="cyan">
            {titleFor(request)}
          </Text>
          <Spacer />
          <Text dimColor>skills@{TESTED_SKILLS_VERSION}</Text>
        </Box>

        {step === 'source' && (
          <Box flexDirection="column" marginTop={1}>
            <Text>Enter a Git repository, URL, or local Skill directory:</Text>
            <Text color="cyan">› {source}</Text>
            <Text dimColor>Example: vercel-labs/agent-skills</Text>
          </Box>
        )}

        {step === 'previewing' && (
          <Box flexDirection="column" marginTop={1}>
            <Text color="yellow">Reading source without installing…</Text>
            {logs.slice(-8).map((line, index) => (
              <Text key={`${index}:${line}`} dimColor>
                {line}
              </Text>
            ))}
          </Box>
        )}

        {step === 'skills' && (
          <Box flexDirection="column" marginTop={1}>
            <Text>Select Skills from {source}:</Text>
            {selectionList(skillItems, selectedSkills, cursor)}
          </Box>
        )}

        {step === 'agents' && (
          <Box flexDirection="column" marginTop={1}>
            <Text>Select target Agents:</Text>
            {selectionList(selectableAgents, selectedAgents, cursor)}
          </Box>
        )}

        {step === 'scope' && (
          <Box flexDirection="column" marginTop={1}>
            <Text>Select installation scope:</Text>
            {selectionList(
              currentItems,
              new Set([currentItems[cursor]?.id ?? scope]),
              cursor,
            )}
          </Box>
        )}

        {step === 'mode' && (
          <Box flexDirection="column" marginTop={1}>
            <Text>Select installation method:</Text>
            {selectionList(currentItems, new Set([currentItems[cursor]?.id ?? mode]), cursor)}
          </Box>
        )}

        {step === 'confirm' && plannedCommand && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Review command</Text>
            <Text color="cyan" wrap="wrap">
              {plannedCommand.displayCommand}
            </Text>
            <Text>
              <Text dimColor>Scope   </Text>
              {plannedCommand.scope}
            </Text>
            {plannedCommand.agentIds.length > 0 ? (
              <Text>
                <Text dimColor>Agents  </Text>
                {plannedCommand.agentIds.join(', ')}
              </Text>
            ) : null}
            <Text>
              <Text dimColor>Skills  </Text>
              {plannedCommand.skillNames.join(', ')}
            </Text>
            <Text color="green">A transaction snapshot will be created before execution.</Text>
            <Box marginTop={1}>
              <Text color="green" bold>
                Press y to execute
              </Text>
              <Text dimColor> · esc cancel</Text>
            </Box>
          </Box>
        )}

        {step === 'executing' && (
          <Box flexDirection="column" marginTop={1}>
            <Text color="yellow">Executing and verifying…</Text>
            {logs.slice(-10).map((line, index) => (
              <Text key={`${index}:${line}`} dimColor wrap="truncate-end">
                {line}
              </Text>
            ))}
            <Text dimColor>ctrl+c cancel</Text>
          </Box>
        )}

        {step === 'result' && result && (
          <Box flexDirection="column" marginTop={1}>
            <Text
              bold
              color={
                result.verification.status === 'verified'
                  ? 'green'
                  : result.verification.status === 'failed'
                    ? 'red'
                    : 'yellow'
              }
            >
              {result.verification.status.toUpperCase()} · exit {result.execution.exitCode} ·{' '}
              {result.execution.durationMs}ms
            </Text>
            {result.verification.messages.map((message) => (
              <Text key={message}>{message}</Text>
            ))}
            <Text wrap="truncate-middle">
              <Text dimColor>Snapshot </Text>
              {result.snapshot.id}
            </Text>
            <Text dimColor>enter close</Text>
          </Box>
        )}

        {step === 'error' && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold color="red">
              Unable to continue
            </Text>
            <Text>{error}</Text>
            {logs.slice(-6).map((line, index) => (
              <Text key={`${index}:${line}`} dimColor>
                {line}
              </Text>
            ))}
            <Text dimColor>enter close</Text>
          </Box>
        )}
      </Box>

      {!['confirm', 'executing', 'result', 'error', 'previewing'].includes(step) ? (
        <Box marginTop={1}>
          <Text inverse> ↑↓ </Text>
          <Text dimColor> move </Text>
          {step === 'skills' || step === 'agents' ? (
            <>
              <Text inverse> space </Text>
              <Text dimColor> select </Text>
              <Text inverse> a </Text>
              <Text dimColor> all </Text>
            </>
          ) : null}
          <Text inverse> enter </Text>
          <Text dimColor> next </Text>
          <Text inverse> esc </Text>
          <Text dimColor> cancel</Text>
        </Box>
      ) : null}
    </Box>
  );
}
