import {randomUUID} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {basename, dirname, resolve} from 'node:path';

import {
  buildInstallPlan,
  buildRemovePlan,
} from '../adapters/skills-cli/command-builder.js';
import {resolveInstallMutationFootprint} from '../adapters/skills-cli/target-resolver.js';
import type {SpawnProcess} from '../adapters/skills-cli/executor.js';
import type {SkillsCommandPlan} from '../adapters/skills-cli/types.js';
import type {OperationResult} from './skill-operations.js';
import {executeOperation} from './skill-operations.js';
import type {ProfileDiff, ProfileDiffEntry} from '../domain/profile.js';
import type {Inventory} from '../domain/types.js';
import {OperationError} from '../domain/operation-errors.js';
import {buildInventory} from './build-inventory.js';
import {resolveDataRoot} from '../platform/data-paths.js';
import type {
  AcquireWriteLockOptions,
  DataRootWriteLease,
} from '../platform/write-lock.js';
import {
  assertDataRootWriteLease,
  withDataRootWriteLease,
} from '../platform/write-lock.js';
import {mutationPlanningInventorySignature} from './inventory-signature.js';

export interface ProfileApplyPlanItem {
  entry: ProfileDiffEntry;
  action: 'install' | 'remove' | 'skip';
  command?: SkillsCommandPlan;
  reason?: string;
}

export interface ProfileApplyResult {
  inventory: Inventory;
  operations: OperationResult[];
  skipped: ProfileApplyPlanItem[];
}

export interface ApplyProfilePlanOptions {
  dataRoot?: string;
  spawnProcess?: SpawnProcess;
  signal?: AbortSignal;
  onProgress?: (item: ProfileApplyPlanItem, index: number, total: number) => void;
  lease?: DataRootWriteLease;
  lockOptions?: AcquireWriteLockOptions;
}

function physicalPathKey(path: string): string {
  let cursor = resolve(path);
  const missingSegments: string[] = [];
  while (true) {
    try {
      return resolve(realpathSync.native(cursor), ...missingSegments);
    } catch {
      const parent = dirname(cursor);
      if (parent === cursor) {
        return resolve(path);
      }
      missingSegments.unshift(basename(cursor));
      cursor = parent;
    }
  }
}

export function buildProfileApplyPlan(
  diff: ProfileDiff,
  inventory: Inventory,
): ProfileApplyPlanItem[] {
  return diff.entries.flatMap((entry): ProfileApplyPlanItem[] => {
    if (entry.expected) {
      const items: ProfileApplyPlanItem[] = [];
      if (entry.actionableAgentIds.length > 0 && entry.expected.source) {
        const command = buildInstallPlan({
            source: entry.expected.source,
            skillNames: [entry.expected.name],
            agentIds: entry.actionableAgentIds,
            scope: entry.expected.scope,
            mode: entry.expected.mode,
            cwd: inventory.environment.projectRoot,
          });
        const actionablePaths = new Set(
          resolveInstallMutationFootprint(command, inventory.environment).paths.map(
            (item) => physicalPathKey(item.path),
          ),
        );
        const blockedCurrentPaths = entry.actual
          .filter((installation) =>
            installation.agentIds.some((agentId) => entry.blockedAgentIds.includes(agentId)),
          )
          .flatMap((installation) => [installation.path, installation.realPath]);
        const blockedExpectedPaths =
          entry.blockedAgentIds.length > 0
            ? resolveInstallMutationFootprint(
                buildInstallPlan({
                  source: entry.expected.source,
                  skillNames: [entry.expected.name],
                  agentIds: entry.blockedAgentIds,
                  scope: entry.expected.scope,
                  mode: entry.expected.mode,
                  cwd: inventory.environment.projectRoot,
                }),
                inventory.environment,
              ).paths.map((item) => item.path)
            : [];
        const overlapsBlockedTarget = [...blockedCurrentPaths, ...blockedExpectedPaths].some(
          (path) => actionablePaths.has(physicalPathKey(path)),
        );
        if (overlapsBlockedTarget) {
          return [
            {
              entry,
              action: 'skip',
              reason:
                'Physical install footprint overlaps a blocked Agent target; refusing to overwrite.',
            },
          ];
        }
        items.push({entry, action: 'install', command});
      }
      if (entry.blockedAgentIds.length > 0) {
        const reason =
          entry.sourceUnknownAgentIds.length > 0
            ? 'Source is unknown; refusing to overwrite.'
            : !entry.expected.source
              ? 'Missing source; cannot install reproducibly.'
              : 'Installation mode cannot be proven from current target topology.';
        items.push({entry, action: 'skip', reason});
      }
      return items;
    }
    if (entry.status === 'extra' && diff.profile.policy.removeExtras) {
      const agentIds = [...new Set(entry.actual.flatMap((item) => item.agentIds))];
      return [
        {
          entry,
          action: 'remove',
          command: buildRemovePlan({
            skillNames: [entry.skillName],
            agentIds,
            scope: entry.scope,
            cwd: inventory.environment.projectRoot,
          }),
        },
      ];
    }
    return [];
  });
}

async function applyProfilePlanWithLease(
  plan: ProfileApplyPlanItem[],
  inventory: Inventory,
  dataRoot: string,
  lease: DataRootWriteLease,
  options: ApplyProfilePlanOptions,
): Promise<ProfileApplyResult> {
  let currentInventory = inventory;
  const operations: OperationResult[] = [];
  const skipped = plan.filter((item) => item.action === 'skip' || !item.command);
  const executable = plan.filter((item) => item.command && item.action !== 'skip');
  for (let index = 0; index < executable.length; index += 1) {
    const item = executable[index]!;
    options.onProgress?.(item, index, executable.length);
    const result = await executeOperation(item.command!, {
      homeDir: currentInventory.environment.homeDir,
      inventoryBefore: currentInventory,
      dataRoot,
      lease,
      ...(options.signal ? {signal: options.signal} : {}),
      ...(options.spawnProcess ? {spawnProcess: options.spawnProcess} : {}),
    });
    operations.push(result);
    currentInventory = result.inventory;
    if (result.verification.status === 'failed') {
      break;
    }
  }
  return {inventory: currentInventory, operations, skipped};
}

export async function applyProfilePlan(
  plan: ProfileApplyPlanItem[],
  inventory: Inventory,
  options: ApplyProfilePlanOptions = {},
): Promise<ProfileApplyResult> {
  const executable = plan.filter((item) => item.command && item.action !== 'skip');
  if (executable.length === 0) {
    return {
      inventory,
      operations: [],
      skipped: plan.filter((item) => item.action === 'skip' || !item.command),
    };
  }

  const dataRoot = resolveDataRoot(inventory.environment.homeDir, options.dataRoot);
  const plannedInventorySignature = mutationPlanningInventorySignature(inventory);
  const run = async (lease: DataRootWriteLease): Promise<ProfileApplyResult> => {
    const commandEnvironment = executable[0]?.command?.environment ?? {};
    const runtimeEnvironment = {
      ...process.env,
      ...commandEnvironment,
      HOME: commandEnvironment.HOME ?? inventory.environment.homeDir,
    };
    const currentInventory = await buildInventory({
      cwd: inventory.environment.projectRoot,
      homeDir: runtimeEnvironment.HOME,
      runtimeEnvironment,
    });
    const currentInventorySignature = mutationPlanningInventorySignature(currentInventory);
    if (currentInventorySignature !== plannedInventorySignature) {
      throw new OperationError(
        'PROFILE_PLAN_STALE',
        'The Skill inventory changed after this Profile plan was prepared. Review the updated diff before applying it.',
        {
          details: {
            plannedInventorySignature,
            currentInventorySignature,
          },
        },
      );
    }
    return applyProfilePlanWithLease(plan, currentInventory, dataRoot, lease, options);
  };

  if (options.lease) {
    assertDataRootWriteLease(options.lease, dataRoot);
    return run(options.lease);
  }

  return withDataRootWriteLease(
    dataRoot,
    {
      operationId: randomUUID(),
      operationKind: 'profile-apply',
      cwd: inventory.environment.projectRoot,
    },
    run,
    {
      ...options.lockOptions,
      ...(options.signal ? {signal: options.signal} : {}),
    },
  );
}
