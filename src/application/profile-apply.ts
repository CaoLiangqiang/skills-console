import {
  buildInstallPlan,
  buildRemovePlan,
} from '../adapters/skills-cli/command-builder.js';
import type {SpawnProcess} from '../adapters/skills-cli/executor.js';
import type {SkillsCommandPlan} from '../adapters/skills-cli/types.js';
import type {OperationResult} from './skill-operations.js';
import {executeOperation} from './skill-operations.js';
import type {ProfileDiff, ProfileDiffEntry} from '../domain/profile.js';
import type {Inventory} from '../domain/types.js';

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

export function buildProfileApplyPlan(
  diff: ProfileDiff,
  inventory: Inventory,
): ProfileApplyPlanItem[] {
  return diff.entries.flatMap((entry): ProfileApplyPlanItem[] => {
    if (entry.status === 'missing' || entry.status === 'source-mismatch') {
      if (!entry.expected?.source) {
        return [{entry, action: 'skip', reason: 'Missing source; cannot install reproducibly.'}];
      }
      return [
        {
          entry,
          action: 'install',
          command: buildInstallPlan({
            source: entry.expected.source,
            skillNames: [entry.expected.name],
            agentIds:
              entry.status === 'missing' && entry.missingAgentIds.length > 0
                ? entry.missingAgentIds
                : entry.expected.agentIds,
            scope: entry.expected.scope,
            mode: entry.expected.mode,
            cwd: inventory.environment.projectRoot,
          }),
        },
      ];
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
    if (entry.status === 'source-unknown') {
      return [{entry, action: 'skip', reason: 'Source is unknown; refusing to overwrite.'}];
    }
    return [];
  });
}

export async function applyProfilePlan(
  plan: ProfileApplyPlanItem[],
  inventory: Inventory,
  options: {
    dataRoot?: string;
    spawnProcess?: SpawnProcess;
    onProgress?: (item: ProfileApplyPlanItem, index: number, total: number) => void;
  } = {},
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
      ...(options.dataRoot ? {dataRoot: options.dataRoot} : {}),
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
