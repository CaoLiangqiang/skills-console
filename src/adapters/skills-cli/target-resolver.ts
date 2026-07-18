import {join, resolve} from 'node:path';

import {agentDefinitions} from '../filesystem/agent-registry.js';
import type {SkillsCommandPlan} from './types.js';
import type {EnvironmentInfo, RootKind, Scope} from '../../domain/types.js';

export interface InstallTargetRoot {
  agentId: string;
  scope: Scope;
  path: string;
  kind: RootKind;
  shared: boolean;
  skillsDirKey: string;
}

export interface MutationPath {
  path: string;
  skillName: string;
  agentIds: string[];
  role: 'agent-target' | 'canonical';
}

export interface MutationFootprint {
  requestedMode: 'symlink' | 'copy';
  effectiveMode: 'symlink' | 'copy';
  targetRoots: InstallTargetRoot[];
  paths: MutationPath[];
}

export function effectiveChildEnvironment(
  plan: SkillsCommandPlan,
  environmentOrHomeDir: EnvironmentInfo | string,
): NodeJS.ProcessEnv {
  const homeDir =
    typeof environmentOrHomeDir === 'string'
      ? environmentOrHomeDir
      : environmentOrHomeDir.homeDir;
  return {
    ...process.env,
    ...plan.environment,
    HOME: plan.environment.HOME ?? homeDir,
  };
}

/**
 * Pinned skills@1.5.17 contract. Scan roots may contain additional legacy,
 * shared, system, or plugin paths and must not be used as install evidence.
 */
export function resolveInstallTargetRoot(
  environment: EnvironmentInfo,
  agentId: string,
  scope: Scope,
  runtimeEnvironment: NodeJS.ProcessEnv = {},
): InstallTargetRoot {
  const definition = agentDefinitions(environment, runtimeEnvironment).find(
    (item) => item.id === agentId,
  );
  if (!definition) {
    throw new Error(`Unsupported Agent install target: ${agentId}`);
  }
  const target = definition.installTargets[scope];
  if (
    target.mutable === false ||
    target.kind === 'system' ||
    target.kind === 'plugin-cache'
  ) {
    throw new Error(`Agent ${agentId} does not support ${scope} Skill installation.`);
  }
  const universal = definition.skillsDirKey === '.agents/skills';
  const kind = universal ? 'shared' : (target.kind ?? 'agent');
  return {
    agentId,
    scope,
    // skills@1.5.17 routes universal Agents through .agents/skills for
    // project and global installs. Per-Agent user roots remain discovery
    // compatibility paths, not physical mutation targets.
    path: universal
      ? canonicalSkillsRoot(environment, scope, runtimeEnvironment)
      : resolve(target.path),
    kind,
    shared: universal || kind === 'shared',
    skillsDirKey: definition.skillsDirKey,
  };
}

export function canonicalSkillsRoot(
  environment: EnvironmentInfo,
  scope: Scope,
  runtimeEnvironment: NodeJS.ProcessEnv = {},
): string {
  const home = runtimeEnvironment.HOME?.trim() || environment.homeDir;
  return resolve(
    scope === 'project'
      ? join(environment.projectRoot, '.agents/skills')
      : join(resolve(environment.cwd, home), '.agents/skills'),
  );
}

function mergeMutationPaths(paths: MutationPath[]): MutationPath[] {
  const merged = new Map<string, MutationPath>();
  for (const item of paths) {
    const current = merged.get(item.path);
    if (!current) {
      merged.set(item.path, {...item, agentIds: [...item.agentIds]});
      continue;
    }
    current.agentIds = [...new Set([...current.agentIds, ...item.agentIds])].sort();
    if (item.role === 'canonical') {
      current.role = 'canonical';
    }
  }
  return [...merged.values()].sort((left, right) => left.path.localeCompare(right.path));
}

export function resolveInstallMutationFootprint(
  plan: SkillsCommandPlan,
  environment: EnvironmentInfo,
  runtimeEnvironment = effectiveChildEnvironment(plan, environment),
): MutationFootprint {
  if (
    (plan.kind !== 'install' && plan.kind !== 'update') ||
    !plan.scope ||
    !plan.requestedMode
  ) {
    throw new Error('Install/update mutation footprints require scope and requested mode.');
  }
  const targetRoots = plan.agentIds.map((agentId) =>
    resolveInstallTargetRoot(environment, agentId, plan.scope!, runtimeEnvironment),
  );
  const effectiveMode =
    plan.requestedMode === 'symlink' &&
    new Set(targetRoots.map((target) => target.skillsDirKey)).size > 1
      ? 'symlink'
      : 'copy';
  const paths: MutationPath[] = [];
  for (const skillName of plan.skillNames) {
    if (effectiveMode === 'copy') {
      for (const target of targetRoots) {
        paths.push({
          path: resolve(target.path, skillName),
          skillName,
          agentIds: [target.agentId],
          role: 'agent-target',
        });
      }
      continue;
    }

    const canonicalPath = resolve(
      canonicalSkillsRoot(environment, plan.scope, runtimeEnvironment),
      skillName,
    );
    paths.push({
      path: canonicalPath,
      skillName,
      agentIds: [...plan.agentIds],
      role: 'canonical',
    });
    for (const target of targetRoots.filter((item) => item.skillsDirKey !== '.agents/skills')) {
      paths.push({
        path: resolve(target.path, skillName),
        skillName,
        agentIds: [target.agentId],
        role: 'agent-target',
      });
    }
  }
  return {
    requestedMode: plan.requestedMode,
    effectiveMode,
    targetRoots,
    paths: mergeMutationPaths(paths),
  };
}

export function resolveRemovalTargetPaths(
  plan: SkillsCommandPlan,
  environment: EnvironmentInfo,
  runtimeEnvironment = effectiveChildEnvironment(plan, environment),
): MutationPath[] {
  if (plan.kind !== 'remove' || !plan.scope) {
    throw new Error('Removal target paths require a remove plan with scope.');
  }
  const definitions = new Map(
    agentDefinitions(environment, runtimeEnvironment).map((definition) => [
      definition.id,
      definition,
    ]),
  );
  const paths: MutationPath[] = [];
  for (const skillName of plan.skillNames) {
    paths.push({
      path: resolve(
        canonicalSkillsRoot(environment, plan.scope, runtimeEnvironment),
        skillName,
      ),
      skillName,
      agentIds: [...plan.agentIds],
      role: 'canonical',
    });
    for (const agentId of plan.agentIds) {
      const target = resolveInstallTargetRoot(
        environment,
        agentId,
        plan.scope!,
        runtimeEnvironment,
      );
      paths.push({
        path: resolve(target.path, skillName),
        skillName,
        agentIds: [agentId],
        role: 'agent-target',
      });

      // skills@1.5.17 getInstallPath() routes universal Agents through the
      // canonical .agents root, while removeCommand() additionally cleans
      // their configured globalSkillsDir for legacy global installations.
      if (plan.scope === 'user' && target.skillsDirKey === '.agents/skills') {
        const definition = definitions.get(agentId);
        const legacyGlobalRoot = definition?.userRoots.find(
          (root) =>
            root.mutable !== false &&
            root.kind !== 'shared' &&
            root.kind !== 'system' &&
            root.kind !== 'plugin-cache' &&
            resolve(root.path) !== resolve(target.path),
        );
        if (legacyGlobalRoot) {
          paths.push({
            path: resolve(legacyGlobalRoot.path, skillName),
            skillName,
            agentIds: [agentId],
            role: 'agent-target',
          });
        }
      }
    }
  }
  return mergeMutationPaths(paths);
}
