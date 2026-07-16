import {lstat, rename, stat} from 'node:fs/promises';
import {dirname, isAbsolute, join, relative, resolve} from 'node:path';

import type {SkillsCommandPlan} from '../adapters/skills-cli/types.js';
import type {OperationRecord, OperationSnapshot} from '../domain/operations.js';
import type {Diagnostic, Inventory, SkillInstallation, SkillRoot} from '../domain/types.js';
import {
  createOperationSnapshot,
  finalizeOperationSnapshot,
} from './backup-manager.js';
import {buildInventory} from './build-inventory.js';
import {
  createHistoryRecord,
  saveHistoryRecord,
} from './history-store.js';

export interface DoctorFixPlan {
  kind: 'rename-skill-directory';
  diagnosticId: string;
  description: string;
  sourcePath: string;
  targetPath: string;
  skillName: string;
  agentIds: string[];
  root: SkillRoot;
  installation: SkillInstallation;
}

export interface DoctorFixResult {
  inventory: Inventory;
  record: OperationRecord;
  snapshot: OperationSnapshot;
  message: string;
}

function isContained(root: string, target: string): boolean {
  const relativePath = relative(resolve(root), resolve(target));
  return Boolean(relativePath) && !relativePath.startsWith('..') && !isAbsolute(relativePath);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

export async function buildDoctorFixPlan(
  diagnostic: Diagnostic,
  inventory: Inventory,
): Promise<DoctorFixPlan | undefined> {
  if (diagnostic.code !== 'name-directory-mismatch') {
    return undefined;
  }
  const installation = inventory.installations.find((item) =>
    item.diagnostics.some((itemDiagnostic) => itemDiagnostic.id === diagnostic.id),
  );
  if (!installation?.mutable) {
    return undefined;
  }
  const root = inventory.roots.find(
    (candidate) => candidate.mutable && isContained(candidate.path, installation.path),
  );
  if (!root) {
    return undefined;
  }
  const targetPath = join(dirname(installation.path), installation.skillName);
  if (!isContained(root.path, targetPath) || (await pathExists(targetPath))) {
    return undefined;
  }
  return {
    kind: 'rename-skill-directory',
    diagnosticId: diagnostic.id,
    description: `Rename ${installation.directoryName} to ${installation.skillName}`,
    sourcePath: installation.path,
    targetPath,
    skillName: installation.skillName,
    agentIds: installation.agentIds,
    root,
    installation,
  };
}

function commandPlan(fix: DoctorFixPlan, inventory: Inventory): SkillsCommandPlan {
  return {
    kind: 'repair',
    executable: 'internal-doctor-fix',
    args: [],
    cwd: inventory.environment.projectRoot,
    environment: {},
    displayCommand: `skills-console doctor rename '${fix.sourcePath}' '${fix.targetPath}'`,
    mutatesFilesystem: true,
    skillNames: [fix.skillName],
    agentIds: fix.agentIds,
    scope: fix.installation.scope,
    source: undefined,
  };
}

export async function executeDoctorFix(
  fix: DoctorFixPlan,
  inventory: Inventory,
  dataRoot: string,
): Promise<DoctorFixResult> {
  const plan = commandPlan(fix, inventory);
  const snapshot = await createOperationSnapshot(plan, inventory, dataRoot);
  const record = await createHistoryRecord(plan, snapshot.id, dataRoot);
  try {
    await stat(fix.sourcePath);
    if (await pathExists(fix.targetPath)) {
      throw new Error(`Repair target already exists: ${fix.targetPath}`);
    }
    await rename(fix.sourcePath, fix.targetPath);
    const updatedInventory = await buildInventory({
      cwd: inventory.environment.projectRoot,
      homeDir: inventory.environment.homeDir,
    });
    await finalizeOperationSnapshot(snapshot, plan, inventory, updatedInventory);
    const stillBroken = updatedInventory.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === 'name-directory-mismatch' && diagnostic.skillName === fix.skillName,
    );
    record.status = stillBroken ? 'failed' : 'succeeded';
    record.finishedAt = new Date().toISOString();
    record.exitCode = 0;
    record.verificationStatus = stillBroken ? 'failed' : 'verified';
    record.verificationMessages = [
      stillBroken
        ? 'Directory rename completed but the mismatch diagnostic remains.'
        : `Renamed Skill directory to ${fix.skillName}.`,
    ];
    await saveHistoryRecord(record, dataRoot);
    return {
      inventory: updatedInventory,
      record,
      snapshot,
      message: record.verificationMessages[0] ?? 'Repair complete.',
    };
  } catch (caught) {
    record.status = 'failed';
    record.finishedAt = new Date().toISOString();
    record.error = caught instanceof Error ? caught.message : 'Unknown Doctor repair failure.';
    await saveHistoryRecord(record, dataRoot);
    throw caught;
  }
}
