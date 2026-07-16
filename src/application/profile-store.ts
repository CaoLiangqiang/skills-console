import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {basename, dirname, join, resolve} from 'node:path';

import type {SkillsProfile, ProfileSkill} from '../domain/profile.js';
import type {Inventory, Scope} from '../domain/types.js';

const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function defaultProfilePath(projectRoot: string): string {
  return join(projectRoot, 'skills-profile.json');
}

function parseProfile(value: unknown): SkillsProfile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Profile must be a JSON object.');
  }
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 1) {
    throw new Error('Unsupported skills-profile.json schemaVersion.');
  }
  if (typeof record.name !== 'string' || !record.name.trim()) {
    throw new Error('Profile name is required.');
  }
  if (!Array.isArray(record.skills)) {
    throw new Error('Profile skills must be an array.');
  }
  const skills: ProfileSkill[] = record.skills.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`Profile skill at index ${index} must be an object.`);
    }
    const skill = item as Record<string, unknown>;
    if (typeof skill.name !== 'string' || !NAME_PATTERN.test(skill.name)) {
      throw new Error(`Invalid skill name at index ${index}.`);
    }
    if (!Array.isArray(skill.agentIds) || skill.agentIds.length === 0 || skill.agentIds.some((id) => typeof id !== 'string' || !NAME_PATTERN.test(id))) {
      throw new Error(`Invalid agentIds for ${skill.name}.`);
    }
    if (skill.scope !== 'project' && skill.scope !== 'user') {
      throw new Error(`Invalid scope for ${skill.name}.`);
    }
    if (skill.mode !== 'symlink' && skill.mode !== 'copy') {
      throw new Error(`Invalid mode for ${skill.name}.`);
    }
    if (skill.source !== undefined && (typeof skill.source !== 'string' || !skill.source.trim())) {
      throw new Error(`Invalid source for ${skill.name}.`);
    }
    return {
      name: skill.name,
      ...(typeof skill.source === 'string' ? {source: skill.source.trim()} : {}),
      agentIds: [...new Set(skill.agentIds as string[])].sort(),
      scope: skill.scope,
      mode: skill.mode,
    };
  });
  const policyRecord =
    record.policy && typeof record.policy === 'object' && !Array.isArray(record.policy)
      ? (record.policy as Record<string, unknown>)
      : {};
  return {
    schemaVersion: 1,
    name: record.name.trim(),
    ...(typeof record.description === 'string' && record.description.trim()
      ? {description: record.description.trim()}
      : {}),
    policy: {
      removeExtras: policyRecord.removeExtras === true,
      manageUserScope: policyRecord.manageUserScope === true,
    },
    skills,
  };
}

export async function loadProfile(path: string): Promise<SkillsProfile> {
  return parseProfile(JSON.parse(await readFile(resolve(path), 'utf8')) as unknown);
}

export async function saveProfile(path: string, profile: SkillsProfile): Promise<void> {
  const resolvedPath = resolve(path);
  await mkdir(dirname(resolvedPath), {recursive: true});
  const temporaryPath = `${resolvedPath}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
  await rename(temporaryPath, resolvedPath);
}

export function exportInventoryProfile(
  inventory: Inventory,
  options: {scopes?: Scope[]; name?: string} = {},
): SkillsProfile {
  const scopes = options.scopes ?? ['project'];
  const mutable = inventory.installations.filter(
    (installation) => installation.mutable && scopes.includes(installation.scope),
  );
  const grouped = new Map<string, typeof mutable>();
  for (const installation of mutable) {
    const key = [
      installation.skillName,
      installation.scope,
      installation.source ?? '',
      installation.linkKind,
    ].join('\0');
    grouped.set(key, [...(grouped.get(key) ?? []), installation]);
  }
  const skills: ProfileSkill[] = [...grouped.values()]
    .map((installations) => {
      const first = installations[0]!;
      return {
        name: first.skillName,
        ...(first.source ? {source: first.source} : {}),
        agentIds: [...new Set(installations.flatMap((item) => item.agentIds))].sort(),
        scope: first.scope,
        mode: first.linkKind === 'symlink' ? 'symlink' : 'copy',
      } satisfies ProfileSkill;
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.scope.localeCompare(b.scope));
  const projectName = basename(inventory.environment.projectRoot) || 'skills-profile';
  return {
    schemaVersion: 1,
    name: options.name ?? projectName,
    description: `Agent Skills desired state for ${projectName}.`,
    policy: {removeExtras: false, manageUserScope: scopes.includes('user')},
    skills,
  };
}
