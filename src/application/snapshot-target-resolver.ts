import {createHash} from 'node:crypto';
import {dirname, isAbsolute, relative, resolve} from 'node:path';

import {
  resolveInstallMutationFootprint,
  resolveRemovalTargetPaths,
} from '../adapters/skills-cli/target-resolver.js';
import type {SkillsCommandPlan} from '../adapters/skills-cli/types.js';
import type {
  FilesystemFingerprint,
  SnapshotRestoreCapability,
} from '../domain/operations.js';
import type {Inventory, Scope, SkillInstallation, SkillRoot} from '../domain/types.js';

export type SnapshotTargetOrigin = 'command-footprint' | 'inventory-installation';

export interface SnapshotTargetPlan {
  id: string;
  skillName?: string;
  scope: Scope;
  logicalPath: string;
  logicalPaths: string[];
  mutationPath: string;
  allowedRoot: string;
  origin: SnapshotTargetOrigin;
  restoreCapability: SnapshotRestoreCapability;
  capabilityMessage?: string;
}

interface SnapshotTargetCandidate extends Omit<SnapshotTargetPlan, 'id' | 'logicalPaths'> {}

function isContained(root: string, target: string, allowRoot = false): boolean {
  const relativePath = relative(resolve(root), resolve(target));
  if (!relativePath) {
    return allowRoot;
  }
  return !relativePath.startsWith('..') && !isAbsolute(relativePath);
}

function mutableRootForPath(inventory: Inventory, path: string): SkillRoot | undefined {
  return inventory.roots
    .filter((root) => root.mutable && isContained(root.path, path))
    .sort((left, right) => right.path.length - left.path.length)[0];
}

function targetId(candidate: SnapshotTargetCandidate): string {
  const identity = JSON.stringify([
    candidate.scope,
    candidate.skillName,
    resolve(candidate.logicalPath),
    resolve(candidate.mutationPath),
  ]);
  return createHash('sha256').update(identity).digest('hex').slice(0, 24);
}

function capabilityRank(value: SnapshotRestoreCapability): number {
  switch (value) {
    case 'unsupported-special-node':
      return 3;
    case 'unsupported-external-symlink-target':
      return 2;
    case 'unverifiable':
      return 1;
    case 'safe':
      return 0;
  }
}

export function normalizeSnapshotTargetPlans(
  candidates: SnapshotTargetCandidate[],
): SnapshotTargetPlan[] {
  const normalized = candidates
    .map((candidate) => ({
      ...candidate,
      logicalPath: resolve(candidate.logicalPath),
      logicalPaths: [resolve(candidate.logicalPath)],
      mutationPath: resolve(candidate.mutationPath),
      allowedRoot: resolve(candidate.allowedRoot),
    }))
    .sort(
      (left, right) =>
        left.mutationPath.localeCompare(right.mutationPath) ||
        left.logicalPath.localeCompare(right.logicalPath),
    );
  const merged = new Map<string, SnapshotTargetCandidate & {logicalPaths: string[]}>();
  for (const candidate of normalized) {
    const current = merged.get(candidate.mutationPath);
    if (!current) {
      merged.set(candidate.mutationPath, candidate);
      continue;
    }
    if (current.skillName !== candidate.skillName || current.scope !== candidate.scope) {
      throw new Error(
        `Snapshot target ${candidate.mutationPath} maps to multiple skills or scopes.`,
      );
    }
    current.logicalPaths = [
      ...new Set([...current.logicalPaths, ...candidate.logicalPaths]),
    ].sort();
    if (capabilityRank(candidate.restoreCapability) > capabilityRank(current.restoreCapability)) {
      current.restoreCapability = candidate.restoreCapability;
      if (candidate.capabilityMessage === undefined) {
        delete current.capabilityMessage;
      } else {
        current.capabilityMessage = candidate.capabilityMessage;
      }
    }
  }

  const targets = [...merged.values()].sort(
    (left, right) =>
      left.mutationPath.length - right.mutationPath.length ||
      left.mutationPath.localeCompare(right.mutationPath),
  );
  for (let index = 0; index < targets.length; index += 1) {
    for (let next = index + 1; next < targets.length; next += 1) {
      if (isContained(targets[index]!.mutationPath, targets[next]!.mutationPath)) {
        throw new Error(
          `Snapshot mutation targets overlap: ${targets[index]!.mutationPath} and ${targets[next]!.mutationPath}.`,
        );
      }
    }
  }
  return targets.map((candidate) => ({...candidate, id: targetId(candidate)}));
}

function installationMatchesPlan(
  installation: SkillInstallation,
  plan: SkillsCommandPlan,
): boolean {
  return (
    installation.mutable &&
    plan.skillNames.includes(installation.skillName) &&
    (!plan.scope || installation.scope === plan.scope) &&
    (plan.agentIds.length === 0 ||
      installation.agentIds.some((agentId) => plan.agentIds.includes(agentId)))
  );
}

function candidatesForInstallation(
  installation: SkillInstallation,
  inventory: Inventory,
): SnapshotTargetCandidate[] {
  const logicalPath = resolve(installation.path);
  const mutationPath = resolve(
    installation.linkKind === 'symlink' ? installation.realPath : installation.path,
  );
  const logicalRoot = mutableRootForPath(inventory, logicalPath);
  const mutationRoot = mutableRootForPath(inventory, mutationPath);
  if (installation.linkKind !== 'symlink') {
    return [{
      skillName: installation.skillName,
      scope: installation.scope,
      logicalPath,
      mutationPath,
      allowedRoot: resolve(mutationRoot?.path ?? logicalRoot?.path ?? dirname(mutationPath)),
      origin: 'inventory-installation',
      restoreCapability: mutationRoot ? 'safe' : 'unverifiable',
      ...(mutationRoot
        ? {}
        : {capabilityMessage: 'No mutable Skill root contains the resolved mutation path.'}),
    }];
  }
  const logicalNode: SnapshotTargetCandidate = {
    skillName: installation.skillName,
    scope: installation.scope,
    logicalPath,
    mutationPath: logicalPath,
    allowedRoot: resolve(logicalRoot?.path ?? dirname(logicalPath)),
    origin: 'inventory-installation',
    restoreCapability: logicalRoot ? 'safe' : 'unverifiable',
    ...(logicalRoot
      ? {}
      : {capabilityMessage: 'No mutable Skill root contains the logical symlink node.'}),
  };
  if (installation.linkKind === 'symlink' && !mutationRoot) {
    return [logicalNode, {
      skillName: installation.skillName,
      scope: installation.scope,
      logicalPath,
      mutationPath,
      allowedRoot: resolve(logicalRoot?.path ?? dirname(logicalPath)),
      origin: 'inventory-installation',
      restoreCapability: 'unsupported-external-symlink-target',
      capabilityMessage: 'The symlink target is outside every mutable Skill root.',
    }];
  }
  return [logicalNode, {
    skillName: installation.skillName,
    scope: installation.scope,
    logicalPath,
    mutationPath,
    allowedRoot: resolve(mutationRoot?.path ?? logicalRoot?.path ?? dirname(mutationPath)),
    origin: 'inventory-installation',
    restoreCapability: mutationRoot ? 'safe' : 'unverifiable',
  }];
}

function candidateForFootprintPath(
  path: string,
  skillName: string,
  scope: Scope,
  inventory: Inventory,
  options: {trustPinnedInstallTarget?: boolean} = {},
): SnapshotTargetCandidate {
  const mutationPath = resolve(path);
  const root = mutableRootForPath(inventory, mutationPath);
  const restoreCapability =
    root || options.trustPinnedInstallTarget ? 'safe' : 'unverifiable';
  return {
    skillName,
    scope,
    logicalPath: mutationPath,
    mutationPath,
    allowedRoot: resolve(root?.path ?? dirname(mutationPath)),
    origin: 'command-footprint',
    restoreCapability,
    ...(restoreCapability === 'safe'
      ? {}
      : {capabilityMessage: 'No mutable Skill root contains the command target.'}),
  };
}

export function resolveSnapshotTargetPlans(
  plan: SkillsCommandPlan,
  inventory: Inventory,
  runtimeEnvironment?: NodeJS.ProcessEnv,
): SnapshotTargetPlan[] {
  if (plan.kind === 'preview') {
    throw new Error('Preview commands do not have snapshot mutation targets.');
  }
  if (!plan.scope) {
    throw new Error('Snapshot mutation targets require an explicit scope.');
  }

  if (plan.kind === 'install' || plan.kind === 'update') {
    const footprint = resolveInstallMutationFootprint(
      plan,
      inventory.environment,
      runtimeEnvironment,
    );
    return normalizeSnapshotTargetPlans(
      footprint.paths.map((item) =>
        candidateForFootprintPath(item.path, item.skillName, plan.scope!, inventory, {
          // Install paths are resolved from the pinned Agent registry even when
          // the target Agent has not been detected yet and therefore has no
          // discovery root in the pre-operation inventory.
          trustPinnedInstallTarget: plan.kind === 'install',
        }),
      ),
    );
  }
  if (plan.kind === 'remove') {
    return normalizeSnapshotTargetPlans(
      resolveRemovalTargetPaths(plan, inventory.environment, runtimeEnvironment).map((item) =>
        candidateForFootprintPath(item.path, item.skillName, plan.scope!, inventory),
      ),
    );
  }
  return normalizeSnapshotTargetPlans(
    inventory.installations
      .filter((installation) => installationMatchesPlan(installation, plan))
      .flatMap((installation) => candidatesForInstallation(installation, inventory)),
  );
}

export function capabilityForFingerprint(
  target: SnapshotTargetPlan,
  fingerprint: FilesystemFingerprint,
): Pick<SnapshotTargetPlan, 'restoreCapability' | 'capabilityMessage'> {
  if (fingerprint.nodeKind === 'special') {
    return {
      restoreCapability: 'unsupported-special-node',
      capabilityMessage: 'Special filesystem nodes are fingerprinted but cannot be restored.',
    };
  }
  return {
    restoreCapability: target.restoreCapability,
    ...(target.capabilityMessage === undefined
      ? {}
      : {capabilityMessage: target.capabilityMessage}),
  };
}
