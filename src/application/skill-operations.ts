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
import type {OperationRecord, OperationSnapshot} from '../domain/operations.js';
import {
  createOperationSnapshot,
  finalizeOperationSnapshot,
} from './backup-manager.js';
import {
  createHistoryRecord,
  saveHistoryRecord,
} from './history-store.js';
import {resolveDataRoot} from '../platform/data-paths.js';
import {redactSensitiveText} from '../platform/redaction.js';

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

export function verifyOperation(plan: SkillsCommandPlan, inventory: Inventory): OperationVerification {
  if (plan.kind === 'preview') {
    return {status: 'indeterminate', messages: ['Preview commands do not change inventory.']};
  }

  const matching = inventory.installations.filter(
    (installation) =>
      plan.skillNames.includes(installation.skillName) &&
      (!plan.scope || installation.scope === plan.scope) &&
      (plan.agentIds.length === 0 ||
        installation.agentIds.some((agentId) => plan.agentIds.includes(agentId))),
  );

  if (plan.kind === 'remove') {
    const remaining = matching.filter((installation) => installation.mutable);
    return remaining.length === 0
      ? {status: 'verified', messages: ['Selected mutable installations are no longer present.']}
      : {
          status: 'failed',
          messages: [`${remaining.length} selected mutable installation(s) are still present.`],
        };
  }

  const presentNames = new Set(matching.map((installation) => installation.skillName));
  const missingNames = plan.skillNames.filter((skillName) => !presentNames.has(skillName));
  if (missingNames.length > 0) {
    return {
      status: 'failed',
      messages: [`Missing after ${plan.kind}: ${missingNames.join(', ')}`],
    };
  }

  return {
    status: plan.kind === 'install' ? 'verified' : 'indeterminate',
    messages: [
      plan.kind === 'install'
        ? 'All selected skills were found in the requested scope.'
        : 'Skills remain present; content-level update verification is not available.',
    ],
  };
}

export async function executeOperation(
  plan: SkillsCommandPlan,
  options: {
    signal?: AbortSignal;
    onOutput?: (output: CommandOutput) => void;
    homeDir?: string;
    spawnProcess?: SpawnProcess;
    inventoryBefore?: Inventory;
    dataRoot?: string;
  } = {},
): Promise<OperationResult> {
  if (!plan.mutatesFilesystem || plan.kind === 'preview' || plan.kind === 'repair') {
    throw new Error('executeOperation requires a mutating command plan.');
  }
  const before =
    options.inventoryBefore ??
    (await buildInventory({
      cwd: plan.cwd,
      ...(options.homeDir ? {homeDir: options.homeDir} : {}),
    }));
  const dataRoot = resolveDataRoot(before.environment.homeDir, options.dataRoot);
  const snapshot = await createOperationSnapshot(plan, before, dataRoot);
  const record = await createHistoryRecord(plan, snapshot.id, dataRoot);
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
    });
    const inventory = await buildInventory({
      cwd: plan.cwd,
      ...(options.homeDir ? {homeDir: options.homeDir} : {}),
    });
    await finalizeOperationSnapshot(snapshot, plan, before, inventory);
    const noopMessage = reportedNoop(execution);
    const verification =
      noopMessage
        ? {
            status: 'failed' as const,
            messages: [`Upstream completed without changing anything: ${noopMessage}`],
          }
        : execution.exitCode === 0
          ? verifyOperation(plan, inventory)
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
    record.status = 'failed';
    record.finishedAt = new Date().toISOString();
    record.logs = logs;
    record.error = caught instanceof Error ? caught.message : 'Unknown operation failure.';
    await saveHistoryRecord(record, dataRoot);
    throw caught;
  }
}
