import type {
  EnvironmentInfo,
  Scope,
  SkillInstallation,
} from '../domain/types.js';
import {normalizeSkillSource} from './source-identity.js';

export interface UpdateConfiguration {
  source: string;
  agentIds: string[];
  mode: 'symlink' | 'copy';
}

export function resolveUpdateConfiguration(
  skillName: string,
  scope: Scope,
  installations: SkillInstallation[],
  environment: EnvironmentInfo,
): UpdateConfiguration {
  const relevant = installations.filter(
    (installation) =>
      installation.mutable &&
      installation.skillName === skillName &&
      installation.scope === scope,
  );
  if (relevant.length === 0) {
    throw new Error(`No mutable ${scope} installation is available to update.`);
  }
  if (relevant.some((installation) => !installation.source)) {
    throw new Error(
      'The installed source is unknown; a controlled update cannot be reproduced safely.',
    );
  }

  const sourcesByIdentity = new Map<string, string>();
  for (const installation of relevant) {
    const source = installation.source!;
    sourcesByIdentity.set(
      normalizeSkillSource(source, {
        cwd: environment.projectRoot,
        platform: environment.platform,
      }),
      source,
    );
  }
  if (sourcesByIdentity.size !== 1) {
    throw new Error(
      'The selected installations have conflicting sources; update each source topology separately.',
    );
  }

  const agentIds = [...new Set(relevant.flatMap((installation) => installation.agentIds))].sort();
  if (agentIds.length === 0) {
    throw new Error('No target Agents can be proven for this installation.');
  }
  const physicalTargets = [
    ...new Map(relevant.map((installation) => [installation.path, installation])).values(),
  ];
  const hasSymlink = physicalTargets.some(
    (installation) => installation.linkKind === 'symlink',
  );
  const realPathCount = new Set(
    physicalTargets.map((installation) => installation.realPath),
  ).size;
  if (
    hasSymlink
      ? realPathCount !== 1 ||
        physicalTargets.filter(
          (installation) => installation.linkKind === 'directory',
        ).length > 1
      : physicalTargets.some(
          (installation) => installation.linkKind !== 'directory',
        ) || realPathCount !== physicalTargets.length
  ) {
    throw new Error(
      'The current installation topology cannot be reproduced by one controlled update.',
    );
  }

  return {
    source: [...sourcesByIdentity.values()][0]!,
    agentIds,
    mode: hasSymlink ? 'symlink' : 'copy',
  };
}
