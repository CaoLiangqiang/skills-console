import {createHash} from 'node:crypto';
import {resolve} from 'node:path';

import {resolveInstallTargetRoot} from '../adapters/skills-cli/target-resolver.js';
import type {
  ProfileDiff,
  ProfileDiffEntry,
  ProfileDiffStatus,
  ProfileSkill,
  SkillsProfile,
} from '../domain/profile.js';
import type {
  EnvironmentInfo,
  Inventory,
  SkillInstallation,
} from '../domain/types.js';
import {normalizeSkillSource} from './source-identity.js';

function id(...parts: string[]): string {
  return createHash('sha1').update(parts.join('\0')).digest('hex').slice(0, 16);
}

export function normalizeProfileSource(source: string, cwd = process.cwd()): string {
  return normalizeSkillSource(source, {cwd});
}

function installationsForPhysicalTarget(
  installations: SkillInstallation[],
  environment: EnvironmentInfo,
  skillName: string,
  agentId: string,
  scope: SkillInstallation['scope'],
): SkillInstallation[] {
  let target;
  try {
    target = resolveInstallTargetRoot(environment, agentId, scope);
  } catch {
    return [];
  }
  const targetPath = resolve(target.path, skillName);
  return targetPath
    ? installations.filter(
        (installation) =>
          resolve(installation.path) === targetPath ||
          (installation.agentIds.includes(agentId) &&
            installation.rootKind === target.kind),
      )
    : [];
}

function orderedAgentIds(expected: ProfileSkill, values: ReadonlySet<string>): string[] {
  return expected.agentIds.filter((agentId) => values.has(agentId));
}

function assessMode(
  expected: ProfileSkill,
  installationsByAgent: ReadonlyMap<string, SkillInstallation[]>,
  presentAgentIds: string[],
): {
  mismatchAgentIds: string[];
  unknownAgentIds: string[];
} {
  const relevant = presentAgentIds.flatMap(
    (agentId) => installationsByAgent.get(agentId) ?? [],
  );
  const independentTargets = [
    ...new Map(relevant.map((installation) => [installation.path, installation])).values(),
  ];
  if (independentTargets.length === 0) {
    return {mismatchAgentIds: [], unknownAgentIds: []};
  }

  if (expected.mode === 'copy') {
    const allDirectories = independentTargets.every(
      (installation) => installation.linkKind === 'directory',
    );
    const realPathsAreIndependent =
      new Set(independentTargets.map((installation) => installation.realPath)).size ===
      independentTargets.length;
    return allDirectories && realPathsAreIndependent
      ? {mismatchAgentIds: [], unknownAgentIds: []}
      : {mismatchAgentIds: presentAgentIds, unknownAgentIds: []};
  }

  if (independentTargets.length === 1) {
    // A direct symlink is observable. A single canonical directory is ambiguous:
    // inventory lacks TargetResolver evidence proving whether an Agent-facing link
    // should exist, so do not create a permanent false mismatch.
    return independentTargets[0]!.linkKind === 'symlink'
      ? {mismatchAgentIds: [], unknownAgentIds: []}
      : {mismatchAgentIds: [], unknownAgentIds: presentAgentIds};
  }

  const shareCanonicalTarget =
    new Set(independentTargets.map((installation) => installation.realPath)).size === 1;
  const directoryCount = independentTargets.filter(
    (installation) => installation.linkKind === 'directory',
  ).length;
  const hasAgentFacingLink = independentTargets.some(
    (installation) => installation.linkKind === 'symlink',
  );
  return shareCanonicalTarget && directoryCount <= 1 && hasAgentFacingLink
    ? {mismatchAgentIds: [], unknownAgentIds: []}
    : {mismatchAgentIds: presentAgentIds, unknownAgentIds: []};
}

function expectedDiff(
  expected: ProfileSkill,
  actual: SkillInstallation[],
  environment: EnvironmentInfo,
): ProfileDiffEntry {
  const matching = actual.filter(
    (installation) =>
      installation.mutable &&
      installation.skillName === expected.name &&
      installation.scope === expected.scope,
  );
  const installationsByAgent = new Map(
    expected.agentIds.map((agentId) => [
      agentId,
      installationsForPhysicalTarget(
        matching,
        environment,
        expected.name,
        agentId,
        expected.scope,
      ),
    ]),
  );
  const missingAgentIds = expected.agentIds.filter(
    (agentId) => installationsByAgent.get(agentId)?.length === 0,
  );
  const presentAgentIds = expected.agentIds.filter(
    (agentId) => !missingAgentIds.includes(agentId),
  );
  const mode = assessMode(expected, installationsByAgent, presentAgentIds);
  const modeMismatchAgentIds = mode.mismatchAgentIds;
  const modeUnknownAgentIds = mode.unknownAgentIds;
  const sourceUnknownAgentIds: string[] = [];
  const sourceMismatchAgentIds: string[] = [];
  if (expected.source) {
    for (const agentId of presentAgentIds) {
      const candidates = installationsByAgent.get(agentId) ?? [];
      if (candidates.some((installation) => !installation.source)) {
        sourceUnknownAgentIds.push(agentId);
      } else if (
        candidates.some(
          (installation) =>
            normalizeProfileSource(
              installation.source!,
              environment.projectRoot,
            ) !==
            normalizeProfileSource(expected.source!, environment.projectRoot),
        )
      ) {
        sourceMismatchAgentIds.push(agentId);
      }
    }
  }

  const actionable = new Set<string>();
  const blocked = new Set<string>();
  for (const agentId of expected.agentIds) {
    if (sourceUnknownAgentIds.includes(agentId)) {
      blocked.add(agentId);
    } else if (sourceMismatchAgentIds.includes(agentId)) {
      actionable.add(agentId);
    } else if (
      missingAgentIds.includes(agentId) ||
      modeMismatchAgentIds.includes(agentId)
    ) {
      (expected.source ? actionable : blocked).add(agentId);
    } else if (modeUnknownAgentIds.includes(agentId)) {
      blocked.add(agentId);
    }
  }
  const actionableAgentIds = orderedAgentIds(expected, actionable);
  const blockedAgentIds = orderedAgentIds(expected, blocked);

  let status: ProfileDiffStatus = 'satisfied';
  if (missingAgentIds.length > 0) {
    status = 'missing';
  } else if (modeMismatchAgentIds.length > 0) {
    status = 'mode-mismatch';
  } else if (sourceUnknownAgentIds.length > 0) {
    status = 'source-unknown';
  } else if (sourceMismatchAgentIds.length > 0) {
    status = 'source-mismatch';
  } else if (modeUnknownAgentIds.length > 0) {
    status = 'mode-unknown';
  }

  const messages: string[] = [];
  if (missingAgentIds.length > 0) {
    messages.push(`Missing for: ${missingAgentIds.join(', ')}.`);
  }
  if (modeMismatchAgentIds.length > 0) {
    messages.push(`Expected ${expected.mode} mode for: ${modeMismatchAgentIds.join(', ')}.`);
  }
  if (sourceUnknownAgentIds.length > 0) {
    messages.push(
      `Installed Skill has no traceable source metadata for: ${sourceUnknownAgentIds.join(', ')}.`,
    );
  }
  if (sourceMismatchAgentIds.length > 0) {
    messages.push(
      `Installed source identity differs from the profile for: ${sourceMismatchAgentIds.join(', ')}.`,
    );
  }
  if (modeUnknownAgentIds.length > 0) {
    messages.push(
      `Cannot prove ${expected.mode} mode from a single logical target for: ${modeUnknownAgentIds.join(', ')}.`,
    );
  }
  return {
    id: id('expected', expected.scope, expected.name, ...expected.agentIds),
    status,
    skillName: expected.name,
    scope: expected.scope,
    expected,
    actual: matching,
    missingAgentIds,
    modeMismatchAgentIds,
    modeUnknownAgentIds,
    sourceMismatchAgentIds,
    sourceUnknownAgentIds,
    actionableAgentIds,
    blockedAgentIds,
    message:
      messages.length > 0
        ? messages.join(' ')
        : 'Desired Skill is installed for every target Agent.',
  };
}

function extraEntries(profile: SkillsProfile, inventory: Inventory): ProfileDiffEntry[] {
  const scopes = new Set<SkillInstallation['scope']>(['project']);
  if (profile.policy.manageUserScope) {
    scopes.add('user');
  }
  const grouped = new Map<string, SkillInstallation[]>();
  for (const installation of inventory.installations.filter(
    (item) => item.mutable && scopes.has(item.scope),
  )) {
    const expected = profile.skills.some(
      (skill) =>
        skill.name === installation.skillName &&
        skill.scope === installation.scope &&
        skill.agentIds.some(
          (agentId) =>
            installationsForPhysicalTarget(
              [installation],
              inventory.environment,
              skill.name,
              agentId,
              skill.scope,
            ).length > 0,
        ),
    );
    if (expected) {
      continue;
    }
    const key = `${installation.scope}:${installation.skillName}`;
    grouped.set(key, [...(grouped.get(key) ?? []), installation]);
  }
  return [...grouped.entries()].map(([key, actual]) => {
    const first = actual[0]!;
    return {
      id: id('extra', key),
      status: 'extra',
      skillName: first.skillName,
      scope: first.scope,
      actual,
      missingAgentIds: [],
      modeMismatchAgentIds: [],
      modeUnknownAgentIds: [],
      sourceMismatchAgentIds: [],
      sourceUnknownAgentIds: [],
      actionableAgentIds: [],
      blockedAgentIds: [],
      message: profile.policy.removeExtras
        ? 'Installed Skill is not declared and policy allows removal.'
        : 'Installed Skill is not declared; removal policy is disabled.',
    };
  });
}

export function diffProfile(profile: SkillsProfile, inventory: Inventory): ProfileDiff {
  const expectedEntries = profile.skills
    .filter((skill) => profile.policy.manageUserScope || skill.scope !== 'user')
    .map((skill) => expectedDiff(skill, inventory.installations, inventory.environment));
  const entries = [...expectedEntries, ...extraEntries(profile, inventory)].sort(
    (a, b) => a.status.localeCompare(b.status) || a.skillName.localeCompare(b.skillName),
  );
  const summary = {
    satisfied: entries.filter((entry) => entry.status === 'satisfied').length,
    missing: entries.filter((entry) => entry.missingAgentIds.length > 0).length,
    modeMismatch: entries.filter((entry) => entry.modeMismatchAgentIds.length > 0).length,
    modeUnknown: entries.filter((entry) => entry.modeUnknownAgentIds.length > 0).length,
    sourceMismatch: entries.filter((entry) => entry.sourceMismatchAgentIds.length > 0).length,
    sourceUnknown: entries.filter((entry) => entry.sourceUnknownAgentIds.length > 0).length,
    extra: entries.filter((entry) => entry.status === 'extra').length,
  };
  const hasActionableChanges =
    entries.some((entry) => entry.actionableAgentIds.length > 0) ||
    (profile.policy.removeExtras && summary.extra > 0);
  const hasBlockedChanges = entries.some((entry) => entry.blockedAgentIds.length > 0);
  const hasDrift = hasActionableChanges || hasBlockedChanges;
  return {
    profile,
    entries,
    summary,
    hasDrift,
    hasActionableChanges,
    hasBlockedChanges,
    hasChanges: hasActionableChanges,
  };
}
