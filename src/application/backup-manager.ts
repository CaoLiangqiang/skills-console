import {randomUUID} from 'node:crypto';
import {cp, lstat, mkdir, readFile, readlink, realpath, rename, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {dirname, isAbsolute, join, relative, resolve} from 'node:path';

import type {SkillsCommandPlan} from '../adapters/skills-cli/types.js';
import type {
  BackupEntry,
  OperationSnapshot,
  RestoreResult,
} from '../domain/operations.js';
import type {Inventory, SkillInstallation} from '../domain/types.js';
import {backupsDirectory} from '../platform/data-paths.js';

function isContained(root: string, target: string, allowRoot = false): boolean {
  const relativePath = relative(resolve(root), resolve(target));
  if (!relativePath) {
    return allowRoot;
  }
  return !relativePath.startsWith('..') && !isAbsolute(relativePath);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

function matchesPlan(installation: SkillInstallation, plan: SkillsCommandPlan): boolean {
  return (
    installation.mutable &&
    plan.skillNames.includes(installation.skillName) &&
    (!plan.scope || installation.scope === plan.scope) &&
    (plan.agentIds.length === 0 ||
      installation.agentIds.some((agentId) => plan.agentIds.includes(agentId)))
  );
}

function allowedRootsForPlan(inventory: Inventory, plan: SkillsCommandPlan): string[] {
  return [
    ...new Set(
      inventory.roots
        .filter((root) => root.mutable)
        .filter((root) => !plan.scope || root.scope === plan.scope)
        .filter(
          (root) =>
            plan.agentIds.length === 0 ||
            root.agentIds.some((agentId) => plan.agentIds.includes(agentId)),
        )
        .map((root) => resolve(root.path)),
    ),
  ];
}

async function writeSnapshot(snapshot: OperationSnapshot): Promise<void> {
  const finalPath = join(snapshot.directory, 'snapshot.json');
  const temporaryPath = `${finalPath}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  await rename(temporaryPath, finalPath);
}

export async function createOperationSnapshot(
  plan: SkillsCommandPlan,
  inventory: Inventory,
  dataRoot: string,
): Promise<OperationSnapshot> {
  if (plan.kind === 'preview') {
    throw new Error('Cannot snapshot a preview command.');
  }
  const id = randomUUID();
  const directory = join(backupsDirectory(dataRoot), id);
  const contentDirectory = join(directory, 'content');
  await mkdir(contentDirectory, {recursive: true});
  const allowedRoots = allowedRootsForPlan(inventory, plan);
  const existing = inventory.installations.filter((installation) => matchesPlan(installation, plan));
  const entries: BackupEntry[] = [];

  for (const installation of existing) {
    const containingRoot = allowedRoots.find((root) => isContained(root, installation.path));
    if (!containingRoot) {
      throw new Error(`Refusing to back up a path outside approved Skill roots: ${installation.path}`);
    }
    const entryId = randomUUID();
    const backupRelativePath = join('content', entryId);
    const backupPath = join(directory, backupRelativePath);
    let linkTarget: string | undefined;
    if (installation.linkKind === 'symlink') {
      linkTarget = await readlink(installation.path);
    }
    await cp(installation.realPath, backupPath, {
      recursive: true,
      force: false,
      errorOnExist: true,
      preserveTimestamps: true,
    });
    entries.push({
      id: entryId,
      skillName: installation.skillName,
      originalPath: resolve(installation.path),
      realPath: resolve(installation.realPath),
      backupRelativePath,
      linkKind: installation.linkKind,
      linkTarget,
      scope: installation.scope,
    });
  }

  const snapshot: OperationSnapshot = {
    schemaVersion: 1,
    id,
    operationKind: plan.kind,
    createdAt: new Date().toISOString(),
    restoredAt: undefined,
    directory,
    allowedRoots,
    entries,
    createdPaths: [],
  };
  await writeSnapshot(snapshot);
  return snapshot;
}

export async function finalizeOperationSnapshot(
  snapshot: OperationSnapshot,
  plan: SkillsCommandPlan,
  before: Inventory,
  after: Inventory,
): Promise<OperationSnapshot> {
  const beforePaths = new Set(
    before.installations.filter((installation) => matchesPlan(installation, plan)).map((item) => resolve(item.path)),
  );
  snapshot.createdPaths = after.installations
    .filter((installation) => matchesPlan(installation, plan))
    .map((item) => resolve(item.path))
    .filter((path) => !beforePaths.has(path));
  await writeSnapshot(snapshot);
  return snapshot;
}

export async function loadOperationSnapshot(
  snapshotId: string,
  dataRoot: string,
): Promise<OperationSnapshot> {
  const directory = join(backupsDirectory(dataRoot), snapshotId);
  const parsed = JSON.parse(await readFile(join(directory, 'snapshot.json'), 'utf8')) as OperationSnapshot;
  if (parsed.schemaVersion !== 1 || parsed.id !== snapshotId) {
    throw new Error('Unsupported or mismatched snapshot manifest.');
  }
  parsed.directory = directory;
  return parsed;
}

function assertRestorablePath(snapshot: OperationSnapshot, path: string): void {
  if (!snapshot.allowedRoots.some((root) => isContained(root, path))) {
    throw new Error(`Refusing to restore a path outside recorded Skill roots: ${path}`);
  }
}

export async function restoreOperationSnapshot(
  snapshot: OperationSnapshot,
): Promise<RestoreResult> {
  const fallbacks: string[] = [];
  let removedCreatedPaths = 0;
  let restoredEntries = 0;

  for (const createdPath of snapshot.createdPaths) {
    assertRestorablePath(snapshot, createdPath);
    if (await pathExists(createdPath)) {
      await rm(createdPath, {recursive: true, force: true});
      removedCreatedPaths += 1;
    }
  }

  for (const entry of snapshot.entries) {
    assertRestorablePath(snapshot, entry.originalPath);
    const backupPath = join(snapshot.directory, entry.backupRelativePath);
    if (!isContained(snapshot.directory, backupPath)) {
      throw new Error('Snapshot content path escapes its backup directory.');
    }
    await stat(backupPath);
    if (await pathExists(entry.originalPath)) {
      await rm(entry.originalPath, {recursive: true, force: true});
    }
    await mkdir(dirname(entry.originalPath), {recursive: true});

    if (entry.linkKind === 'symlink' && entry.linkTarget) {
      const target = isAbsolute(entry.linkTarget)
        ? entry.linkTarget
        : resolve(dirname(entry.originalPath), entry.linkTarget);
      if (await pathExists(target)) {
        await symlink(entry.linkTarget, entry.originalPath, 'dir');
      } else {
        await cp(backupPath, entry.originalPath, {recursive: true, preserveTimestamps: true});
        fallbacks.push(`${entry.skillName}: restored as a directory because its link target is missing.`);
      }
    } else {
      await cp(backupPath, entry.originalPath, {recursive: true, preserveTimestamps: true});
    }
    restoredEntries += 1;
  }

  snapshot.restoredAt = new Date().toISOString();
  await writeSnapshot(snapshot);
  return {snapshotId: snapshot.id, restoredEntries, removedCreatedPaths, fallbacks};
}
