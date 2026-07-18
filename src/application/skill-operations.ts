import {randomUUID} from 'node:crypto';
import {lstat, realpath, stat} from 'node:fs/promises';
import {join, resolve} from 'node:path';

import {buildInventory} from './build-inventory.js';
import {executeSkillsCommand} from '../adapters/skills-cli/executor.js';
import type {SpawnProcess} from '../adapters/skills-cli/executor.js';
import {parseSourceSkills} from '../adapters/skills-cli/source-parser.js';
import type {
  CommandExecution,
  CommandOutput,
  SkillsCommandPlan,
  SourceSkill,
} from '../adapters/skills-cli/types.js';
import type {Inventory} from '../domain/types.js';
import {OperationError} from '../domain/operation-errors.js';
import type {OperationRecord, OperationSnapshot} from '../domain/operations.js';
import {
  createOperationSnapshot,
  finalizeOperationSnapshot,
  snapshotMutationObserved,
} from './backup-manager.js';
import {
  createHistoryRecord,
  saveHistoryRecord,
} from './history-store.js';
import {resolveDataRoot} from '../platform/data-paths.js';
import {redactSensitiveText} from '../platform/redaction.js';
import {
  effectiveChildEnvironment,
  resolveInstallMutationFootprint,
  resolveInstallTargetRoot,
  resolveRemovalTargetPaths,
} from '../adapters/skills-cli/target-resolver.js';
import type {
  MutationFootprint,
  MutationPath,
} from '../adapters/skills-cli/target-resolver.js';
import {readSkillSourceFromLock} from '../adapters/filesystem/skills-lock.js';
import type {
  AcquireWriteLockOptions,
  DataRootWriteLease,
} from '../platform/write-lock.js';
import {
  assertDataRootWriteLease,
  withDataRootWriteLease,
} from '../platform/write-lock.js';
import {mutationPlanningInventorySignature} from './inventory-signature.js';
import {normalizeSkillSource} from './source-identity.js';
import {allocateOperationSequence} from './control-state.js';

export interface OperationVerification {
  status: 'verified' | 'failed' | 'indeterminate';
  messages: string[];
}

export interface OperationResult {
  execution: CommandExecution;
  inventory: Inventory;
  verification: OperationVerification;
  record: OperationRecord;
  snapshot: OperationSnapshot;
}

export interface ExecuteOperationOptions {
  signal?: AbortSignal;
  onOutput?: (output: CommandOutput) => void;
  homeDir?: string;
  spawnProcess?: SpawnProcess;
  inventoryBefore?: Inventory;
  dataRoot?: string;
  lease?: DataRootWriteLease;
  lockOptions?: AcquireWriteLockOptions;
}

interface OperationTarget {
  skillName: string;
  agentId: string | undefined;
}

function operationTargets(plan: SkillsCommandPlan): OperationTarget[] {
  const targets: OperationTarget[] = [];
  for (const skillName of plan.skillNames) {
    if (plan.agentIds.length === 0) {
      targets.push({skillName, agentId: undefined});
      continue;
    }
    targets.push(...plan.agentIds.map((agentId) => ({skillName, agentId})));
  }
  return targets;
}

function targetIsPresent(
  target: OperationTarget,
  plan: SkillsCommandPlan,
  inventory: Inventory,
): boolean {
  return inventory.installations.some(
    (installation) =>
      installation.skillName === target.skillName &&
      (!plan.scope || installation.scope === plan.scope) &&
      (!target.agentId || installation.agentIds.includes(target.agentId)) &&
      installation.mutable,
  );
}

function describeTarget(target: OperationTarget, plan: SkillsCommandPlan): string {
  const agent = target.agentId ? ` for ${target.agentId}` : '';
  const scope = plan.scope ? ` (${plan.scope})` : '';
  return `${target.skillName}${agent}${scope}`;
}

function reportedNoop(execution: CommandExecution): string | undefined {
  const output = stripControlSequences(`${execution.stdout}\n${execution.stderr}`);
  const patterns = [
    /No installed skills found matching:[^\n]*/i,
    /No project skills to update\.?/i,
    /No global skills to check\.?/i,
    /No project skills can be updated in place\.?/i,
    /Successfully removed 0 skill\(s\)/i,
  ];
  return patterns.map((pattern) => pattern.exec(output)?.[0]).find(Boolean);
}

function assertRemovalIsSafe(plan: SkillsCommandPlan, inventory: Inventory): void {
  if (plan.kind !== 'remove' || !plan.scope) {
    return;
  }
  const selected = new Set(plan.agentIds);
  for (const skillName of plan.skillNames) {
    const relevant = inventory.installations.filter(
      (installation) =>
        installation.mutable &&
        installation.skillName === skillName &&
        installation.scope === plan.scope,
    );
    const installedAgentIds = new Set(relevant.flatMap((installation) => installation.agentIds));
    const selectedInstalledAgents = [...installedAgentIds].filter((agentId) =>
      selected.has(agentId),
    );
    const unselectedInstalledAgents = [...installedAgentIds].filter(
      (agentId) => !selected.has(agentId),
    );

    if (
      plan.scope === 'user' &&
      selectedInstalledAgents.length > 0 &&
      unselectedInstalledAgents.length > 0
    ) {
      throw new OperationError(
        'REMOVE_GLOBAL_PROVENANCE_CONFLICT',
        `Global removal of ${skillName} must include every installed Agent because skills@1.5.17 removes the shared source lock entry. Also select: ${unselectedInstalledAgents.join(', ')}.`,
        {details: {skillName, unselectedAgentIds: unselectedInstalledAgents}},
      );
    }

    const selectedSharedInstallations = relevant.filter(
      (installation) =>
        installation.rootKind === 'shared' &&
        installation.agentIds.some((agentId) => selected.has(agentId)),
    );
    for (const installation of selectedSharedInstallations) {
      const physicalConsumers = new Set(
        relevant
          .filter((candidate) => resolve(candidate.realPath) === resolve(installation.realPath))
          .flatMap((candidate) => candidate.agentIds),
      );
      const unselectedConsumers = [...physicalConsumers].filter(
        (agentId) => !selected.has(agentId),
      );
      if (unselectedConsumers.length > 0) {
        throw new OperationError(
          'REMOVE_SHARED_TARGET_CONFLICT',
          `Removal of ${skillName} from a shared canonical target must include every Agent using that target. Also select: ${unselectedConsumers.join(', ')}.`,
          {details: {skillName, unselectedAgentIds: unselectedConsumers}},
        );
      }
    }
  }
}

function stripControlSequences(value: string): string {
  return value.replace(
    /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g,
    '',
  );
}

export async function previewSkillSource(
  plan: SkillsCommandPlan,
  options: {
    signal?: AbortSignal;
    onOutput?: (output: CommandOutput) => void;
    spawnProcess?: SpawnProcess;
  } = {},
): Promise<{execution: CommandExecution; skills: SourceSkill[]}> {
  if (plan.kind !== 'preview' || plan.mutatesFilesystem) {
    throw new Error('Source previews require a read-only preview plan.');
  }
  const execution = await executeSkillsCommand(plan, options);
  if (execution.exitCode !== 0) {
    return {execution, skills: []};
  }
  return {execution, skills: parseSourceSkills(execution.stdout)};
}

async function installedSkillPathExists(path: string): Promise<boolean> {
  try {
    await stat(join(path, 'SKILL.md'));
    return true;
  } catch {
    return false;
  }
}

interface ObservedInstallPath {
  target: MutationPath;
  linkKind: 'directory' | 'symlink';
  realPath: string;
}

async function observeInstallPath(
  target: MutationPath,
): Promise<ObservedInstallPath | undefined> {
  try {
    const [pathStat, resolvedPath] = await Promise.all([
      lstat(target.path),
      realpath(target.path),
      stat(join(target.path, 'SKILL.md')),
    ]);
    if (!pathStat.isDirectory() && !pathStat.isSymbolicLink()) {
      return undefined;
    }
    return {
      target,
      linkKind: pathStat.isSymbolicLink() ? 'symlink' : 'directory',
      realPath: resolve(resolvedPath),
    };
  } catch {
    return undefined;
  }
}

function installModeFailures(
  footprint: MutationFootprint,
  observed: ObservedInstallPath[],
): string[] {
  const failures: string[] = [];
  for (const skillName of [...new Set(footprint.paths.map((item) => item.skillName))]) {
    const paths = observed.filter((item) => item.target.skillName === skillName);
    if (footprint.effectiveMode === 'copy') {
      if (paths.some((item) => item.linkKind !== 'directory')) {
        failures.push(`${skillName}: expected copy mode, found a symbolic link.`);
        continue;
      }
      if (new Set(paths.map((item) => item.realPath)).size !== paths.length) {
        failures.push(`${skillName}: copy targets share the same physical directory.`);
      }
      continue;
    }

    const canonical = paths.filter((item) => item.target.role === 'canonical');
    const agentTargets = paths.filter((item) => item.target.role === 'agent-target');
    if (canonical.some((item) => item.linkKind !== 'directory')) {
      failures.push(`${skillName}: symlink canonical target is not a directory.`);
      continue;
    }
    if (agentTargets.length === 0) {
      failures.push(`${skillName}: requested symlink mode resolved to a copy-only topology.`);
      continue;
    }
    if (agentTargets.some((item) => item.linkKind !== 'symlink')) {
      failures.push(`${skillName}: expected an Agent-facing symbolic link.`);
      continue;
    }
    if (new Set(paths.map((item) => item.realPath)).size !== 1) {
      failures.push(`${skillName}: symlink targets do not share one canonical directory.`);
    }
  }
  return failures;
}

async function shadowedUserTargets(
  plan: SkillsCommandPlan,
  inventory: Inventory,
  runtimeEnvironment: NodeJS.ProcessEnv,
): Promise<string[]> {
  if (plan.scope !== 'user') {
    return [];
  }
  const results = await Promise.all(
    plan.skillNames.flatMap((skillName) =>
      plan.agentIds.map(async (agentId) => {
        const projectTarget = resolveInstallTargetRoot(
          inventory.environment,
          agentId,
          'project',
          runtimeEnvironment,
        );
        const path = resolve(projectTarget.path, skillName);
        return (await installedSkillPathExists(path))
          ? `${skillName} for ${agentId} is shadowed by ${path}`
          : undefined;
      }),
    ),
  );
  return results.filter((item): item is string => Boolean(item));
}

async function installSourceEvidence(
  plan: SkillsCommandPlan,
  inventory: Inventory,
  observed: ObservedInstallPath[],
  runtimeEnvironment: NodeJS.ProcessEnv,
): Promise<{mismatches: string[]; unknown: string[]}> {
  if (!plan.scope || !plan.source) {
    return {mismatches: [], unknown: [...plan.skillNames]};
  }
  const mismatches: string[] = [];
  const unknown: string[] = [];
  const expectedIdentity = normalizeSkillSource(plan.source, {
    cwd: plan.cwd,
    platform: inventory.environment.platform,
  });
  for (const skillName of plan.skillNames) {
    const physicalPaths = new Set(
      observed
        .filter((item) => item.target.skillName === skillName)
        .map((item) => item.realPath),
    );
    const installations = inventory.installations.filter(
      (installation) =>
        installation.skillName === skillName &&
        installation.scope === plan.scope &&
        (physicalPaths.has(resolve(installation.realPath)) ||
          observed.some(
            (item) =>
              item.target.skillName === skillName &&
              resolve(item.target.path) === resolve(installation.path),
          )),
    );
    const lockSource = await readSkillSourceFromLock(
      inventory.environment,
      plan.scope,
      skillName,
      {
        ...(runtimeEnvironment.XDG_STATE_HOME
          ? {XDG_STATE_HOME: runtimeEnvironment.XDG_STATE_HOME}
          : {}),
      },
    );
    const knownSources = [
      ...(lockSource ? [lockSource] : []),
      ...installations
        .map((installation) => installation.source)
        .filter((source): source is string => Boolean(source)),
    ];
    const normalizedSources = new Set(
      knownSources.map((source) =>
        normalizeSkillSource(source, {
          cwd: plan.cwd,
          platform: inventory.environment.platform,
        }),
      ),
    );
    if ([...normalizedSources].some((source) => source !== expectedIdentity)) {
      mismatches.push(`${skillName}: installed source identity differs from the request.`);
    } else if (normalizedSources.size === 0) {
      unknown.push(skillName);
    }
  }
  return {mismatches, unknown};
}

export async function verifyOperation(
  plan: SkillsCommandPlan,
  inventory: Inventory,
  runtimeEnvironment = effectiveChildEnvironment(plan, inventory.environment),
): Promise<OperationVerification> {
  if (plan.kind === 'preview') {
    return {status: 'indeterminate', messages: ['Preview commands do not change inventory.']};
  }

  const targets = operationTargets(plan);

  if (plan.kind === 'remove') {
    const remainingPaths = (
      await Promise.all(
        resolveRemovalTargetPaths(
          plan,
          inventory.environment,
          runtimeEnvironment,
        ).map(async (target) => ({
          target,
          present: await installedSkillPathExists(target.path),
        })),
      )
    ).filter((item) => {
      if (!item.present || item.target.role !== 'canonical') {
        return item.present;
      }
      return !inventory.installations.some(
        (installation) =>
          installation.mutable &&
          installation.skillName === item.target.skillName &&
          installation.scope === plan.scope &&
          installation.agentIds.some((agentId) => !plan.agentIds.includes(agentId)) &&
          (resolve(installation.path) === resolve(item.target.path) ||
            resolve(installation.realPath) === resolve(item.target.path)),
      );
    });
    const remainingTargets = targets.filter((target) =>
      targetIsPresent(target, plan, inventory),
    );
    return remainingTargets.length === 0 && remainingPaths.length === 0
      ? {status: 'verified', messages: ['Selected mutable installations are no longer present.']}
      : {
          status: 'failed',
          messages: [
            `Still present after remove: ${[
              ...remainingTargets.map((target) => describeTarget(target, plan)),
              ...remainingPaths.map((item) => item.target.path),
            ]
              .join(', ')}`,
          ],
        };
  }

  if (plan.kind === 'install' || plan.kind === 'update') {
    if (!plan.scope || !plan.requestedMode) {
      return {
        status: 'indeterminate',
        messages: ['Install verification requires requested scope and mode metadata.'],
      };
    }
    const footprint = resolveInstallMutationFootprint(
      plan,
      inventory.environment,
      runtimeEnvironment,
    );
    const observations = await Promise.all(footprint.paths.map(observeInstallPath));
    const missingPaths = footprint.paths.filter(
      (target) => !observations.some((item) => item?.target.path === target.path),
    );
    if (missingPaths.length > 0) {
      return {
        status: 'failed',
        messages: [
          `Missing after ${plan.kind}: ${missingPaths
            .map((item) => {
              const agents =
                item.agentIds.length > 0
                  ? ` for ${item.agentIds.join(', ')}`
                  : '';
              const scope = plan.scope ? ` (${plan.scope})` : '';
              return `${item.skillName}${agents}${scope} at ${item.path}`;
            })
            .join(', ')}`,
        ],
      };
    }
    const observed = observations.filter(
      (item): item is ObservedInstallPath => Boolean(item),
    );
    const shadowed = await shadowedUserTargets(plan, inventory, runtimeEnvironment);
    if (shadowed.length > 0) {
      return {
        status: 'failed',
        messages: [`Installed targets are not effective: ${shadowed.join(', ')}`],
      };
    }
    const modeFailures = installModeFailures(footprint, observed);
    if (modeFailures.length > 0) {
      return {status: 'failed', messages: [`Mode mismatch after install: ${modeFailures.join(' ')}`]};
    }
    const source = await installSourceEvidence(
      plan,
      inventory,
      observed,
      runtimeEnvironment,
    );
    if (source.mismatches.length > 0) {
      return {
        status: 'failed',
        messages: [`Source mismatch after install: ${source.mismatches.join(' ')}`],
      };
    }
    const modeDescription =
      footprint.requestedMode === footprint.effectiveMode
        ? footprint.effectiveMode
        : `${footprint.effectiveMode} (normalized from requested ${footprint.requestedMode})`;
    if (source.unknown.length > 0) {
      return {
        status: 'indeterminate',
        messages: [
          `${plan.kind === 'update' ? 'Update' : 'Install'} paths and effective ${modeDescription} mode were verified, but source metadata is unavailable for: ${source.unknown.join(', ')}.`,
        ],
      };
    }
    return plan.kind === 'update'
      ? {
          status: 'indeterminate',
          messages: [
            `Update targets, effective ${modeDescription} mode, and normalized source were verified; the installed content revision/hash cannot be independently proven.`,
          ],
        }
      : {
          status: 'verified',
          messages: [
            `Install targets, effective ${modeDescription} mode, and normalized source were verified; installed content revision/hash was not verified.`,
          ],
        };
  }

  const missingTargets = targets.filter(
    (target) => !targetIsPresent(target, plan, inventory),
  );
  if (missingTargets.length > 0) {
    return {
      status: 'failed',
      messages: [
        `Missing after ${plan.kind}: ${missingTargets
          .map((target) => describeTarget(target, plan))
          .join(', ')}`,
      ],
    };
  }

  return {
    status: 'indeterminate',
    messages: ['Skills remain present; content-level update verification is not available.'],
  };
}

async function executeOperationWithLease(
  plan: SkillsCommandPlan,
  before: Inventory,
  dataRoot: string,
  lease: DataRootWriteLease,
  options: ExecuteOperationOptions,
  runtimeEnvironment: NodeJS.ProcessEnv,
): Promise<OperationResult> {
  const operationId = randomUUID();
  const sequence = await allocateOperationSequence(dataRoot, lease);
  const snapshot = await createOperationSnapshot(
    plan,
    before,
    dataRoot,
    runtimeEnvironment,
    {operationId, sequence, lease},
  );
  const record = await createHistoryRecord(plan, snapshot.id, dataRoot);
  let snapshotFinalized = false;
  const logs: string[] = [];
  const collectOutput = (output: CommandOutput) => {
    options.onOutput?.(output);
    logs.push(
      ...redactSensitiveText(stripControlSequences(output.text))
        .split(/\r?\n/)
        .filter((line) => line.trim()),
    );
    if (logs.length > 200) {
      logs.splice(0, logs.length - 200);
    }
  };

  try {
    const execution = await executeSkillsCommand(plan, {
      ...(options.signal ? {signal: options.signal} : {}),
      ...(options.spawnProcess ? {spawnProcess: options.spawnProcess} : {}),
      onOutput: collectOutput,
      onProcessStartPending: () => lease.beginChildRegistration(),
      onProcessStart: (pid) => lease.registerChildPid(pid),
      onProcessStartAbort: () => lease.abortChildRegistration(),
      onProcessClose: (pid) => lease.unregisterChildPid(pid),
    });
    const inventory = await buildInventory({
      cwd: plan.cwd,
      ...(runtimeEnvironment.HOME ? {homeDir: runtimeEnvironment.HOME} : {}),
      runtimeEnvironment,
    });
    await finalizeOperationSnapshot(snapshot, {dataRoot, lease});
    snapshotFinalized = true;
    const noopMessage = reportedNoop(execution);
    const verification =
      noopMessage
        ? {
            status: 'failed' as const,
            messages: [`Upstream completed without changing anything: ${noopMessage}`],
          }
        : execution.exitCode === 0 &&
            plan.kind === 'remove' &&
            !snapshotMutationObserved(snapshot)
          ? {
              status: 'failed' as const,
              messages: [
                'Remove completed without changing any snapshotted target.',
              ],
            }
        : execution.exitCode === 0
          ? await verifyOperation(plan, inventory, runtimeEnvironment)
          : {
              status: 'failed' as const,
              messages: [`Command exited with code ${execution.exitCode}.`],
            };
    record.status = execution.exitCode === 0 && verification.status !== 'failed' ? 'succeeded' : 'failed';
    record.finishedAt = new Date().toISOString();
    record.exitCode = execution.exitCode;
    record.verificationStatus = verification.status;
    record.verificationMessages = verification.messages;
    record.logs = logs;
    await saveHistoryRecord(record, dataRoot);
    return {execution, inventory, verification, record, snapshot};
  } catch (caught) {
    if (!snapshotFinalized) {
      try {
        await finalizeOperationSnapshot(snapshot, {dataRoot, lease});
      } catch {
        // A prepared/incomplete manifest is intentionally not restore-eligible.
      }
    }
    record.status = 'failed';
    record.finishedAt = new Date().toISOString();
    record.logs = logs;
    record.error = caught instanceof Error ? caught.message : 'Unknown operation failure.';
    await saveHistoryRecord(record, dataRoot);
    throw caught;
  }
}

export async function executeOperation(
  plan: SkillsCommandPlan,
  options: ExecuteOperationOptions = {},
): Promise<OperationResult> {
  if (!plan.mutatesFilesystem || plan.kind === 'preview' || plan.kind === 'repair') {
    throw new Error('executeOperation requires a mutating command plan.');
  }

  let seedInventory = options.inventoryBefore;
  if (!seedInventory && !options.homeDir) {
    seedInventory = await buildInventory({cwd: plan.cwd});
  }
  const homeDir = options.homeDir ?? seedInventory!.environment.homeDir;
  const dataRoot = resolveDataRoot(homeDir, options.dataRoot);
  const run = async (lease: DataRootWriteLease): Promise<OperationResult> => {
    const runtimeEnvironment = effectiveChildEnvironment(plan, homeDir);
    const before = await buildInventory({
      cwd: plan.cwd,
      ...(runtimeEnvironment.HOME ? {homeDir: runtimeEnvironment.HOME} : {}),
      runtimeEnvironment,
    });
    if (
      options.inventoryBefore &&
      mutationPlanningInventorySignature(options.inventoryBefore) !==
        mutationPlanningInventorySignature(before)
    ) {
      throw new OperationError(
        'OPERATION_PLAN_STALE',
        'The Skill inventory changed after this operation was prepared. Review the current state before continuing.',
      );
    }
    assertRemovalIsSafe(plan, before);
    return executeOperationWithLease(
      plan,
      before,
      dataRoot,
      lease,
      options,
      runtimeEnvironment,
    );
  };

  if (options.lease) {
    assertDataRootWriteLease(options.lease, dataRoot);
    return run(options.lease);
  }

  return withDataRootWriteLease(
    dataRoot,
    {
      operationId: randomUUID(),
      operationKind: plan.kind,
      cwd: plan.cwd,
    },
    run,
    {
      ...options.lockOptions,
      ...(options.signal ? {signal: options.signal} : {}),
    },
  );
}
