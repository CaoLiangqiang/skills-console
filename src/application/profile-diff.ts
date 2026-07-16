import {createHash} from 'node:crypto';

import type {
  ProfileDiff,
  ProfileDiffEntry,
  ProfileDiffStatus,
  ProfileSkill,
  SkillsProfile,
} from '../domain/profile.js';
import type {Inventory, SkillInstallation} from '../domain/types.js';

function id(...parts: string[]): string {
  return createHash('sha1').update(parts.join('\0')).digest('hex').slice(0, 16);
}

function normalizeSource(source: string): string {
  const trimmed = source.trim().replace(/\.git$/, '').replace(/\/$/, '');
  const githubShorthand = /^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)$/.exec(trimmed);
  if (githubShorthand) {
    return `github.com/${githubShorthand[1]!.toLowerCase()}/${githubShorthand[2]!.toLowerCase()}`;
  }
  try {
    const url = new URL(trimmed.replace(/^git@([^:]+):/, 'ssh://$1/'));
    return `${url.hostname.toLowerCase()}${url.pathname}`.replace(/\/$/, '');
  } catch {
    return trimmed.toLowerCase();
  }
}

function expectedDiff(
  expected: ProfileSkill,
  actual: SkillInstallation[],
): ProfileDiffEntry {
  const matching = actual.filter(
    (installation) =>
      installation.mutable &&
      installation.skillName === expected.name &&
      installation.scope === expected.scope,
  );
  const actualAgents = new Set(matching.flatMap((installation) => installation.agentIds));
  const missingAgentIds = expected.agentIds.filter((agentId) => !actualAgents.has(agentId));
  let status: ProfileDiffStatus = 'satisfied';
  let message = 'Desired Skill is installed for every target Agent.';
  if (missingAgentIds.length > 0) {
    status = 'missing';
    message = `Missing for: ${missingAgentIds.join(', ')}.`;
  } else if (expected.source) {
    const knownSources = matching.map((item) => item.source).filter((source): source is string => Boolean(source));
    if (knownSources.length === 0) {
      status = 'source-unknown';
      message = 'Installed Skill has no traceable source metadata.';
    } else if (!knownSources.some((source) => normalizeSource(source) === normalizeSource(expected.source!))) {
      status = 'source-mismatch';
      message = `Expected ${expected.source}, found ${knownSources.join(', ')}.`;
    }
  }
  return {
    id: id('expected', expected.scope, expected.name, ...expected.agentIds),
    status,
    skillName: expected.name,
    scope: expected.scope,
    expected,
    actual: matching,
    missingAgentIds,
    message,
  };
}

function extraEntries(profile: SkillsProfile, inventory: Inventory): ProfileDiffEntry[] {
  const scopes = new Set(profile.skills.map((skill) => skill.scope));
  if (!profile.policy.manageUserScope) {
    scopes.delete('user');
  }
  const grouped = new Map<string, SkillInstallation[]>();
  for (const installation of inventory.installations.filter(
    (item) => item.mutable && item.isEffective && scopes.has(item.scope),
  )) {
    const expected = profile.skills.some(
      (skill) =>
        skill.name === installation.skillName &&
        skill.scope === installation.scope &&
        installation.agentIds.some((agentId) => skill.agentIds.includes(agentId)),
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
      message: profile.policy.removeExtras
        ? 'Installed Skill is not declared and policy allows removal.'
        : 'Installed Skill is not declared; removal policy is disabled.',
    };
  });
}

export function diffProfile(profile: SkillsProfile, inventory: Inventory): ProfileDiff {
  const expectedEntries = profile.skills
    .filter((skill) => profile.policy.manageUserScope || skill.scope !== 'user')
    .map((skill) => expectedDiff(skill, inventory.installations));
  const entries = [...expectedEntries, ...extraEntries(profile, inventory)].sort(
    (a, b) => a.status.localeCompare(b.status) || a.skillName.localeCompare(b.skillName),
  );
  const summary = {
    satisfied: entries.filter((entry) => entry.status === 'satisfied').length,
    missing: entries.filter((entry) => entry.status === 'missing').length,
    sourceMismatch: entries.filter((entry) => entry.status === 'source-mismatch').length,
    sourceUnknown: entries.filter((entry) => entry.status === 'source-unknown').length,
    extra: entries.filter((entry) => entry.status === 'extra').length,
  };
  return {
    profile,
    entries,
    summary,
    hasChanges:
      summary.missing > 0 ||
      summary.sourceMismatch > 0 ||
      (profile.policy.removeExtras && summary.extra > 0),
  };
}
