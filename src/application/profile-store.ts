import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {basename, dirname, join, resolve} from 'node:path';

import {SUPPORTED_AGENT_IDS} from '../adapters/filesystem/agent-registry.js';
import type {SkillsProfile, ProfileSkill} from '../domain/profile.js';
import type {Inventory, Scope} from '../domain/types.js';
import {sanitizeReplayableSource} from '../platform/redaction.js';

const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SUPPORTED_AGENT_ID_SET = new Set<string>(SUPPORTED_AGENT_IDS);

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
    if (
      !Array.isArray(skill.agentIds) ||
      skill.agentIds.length === 0 ||
      skill.agentIds.some(
        (id) =>
          typeof id !== 'string' ||
          !NAME_PATTERN.test(id) ||
          !SUPPORTED_AGENT_ID_SET.has(id),
      )
    ) {
      throw new Error(`Invalid agentIds for ${skill.name}.`);
    }
    const agentIds = skill.agentIds as string[];
    if (new Set(agentIds).size !== agentIds.length) {
      throw new Error(`Duplicate agentIds for ${skill.name}.`);
    }
    if (skill.scope !== 'project' && skill.scope !== 'user') {
      throw new Error(`Invalid scope for ${skill.name}.`);
    }
    if (skill.mode !== 'symlink' && skill.mode !== 'copy') {
      throw new Error(`Invalid mode for ${skill.name}.`);
    }
    let source: string | undefined;
    if (skill.source !== undefined) {
      if (
        typeof skill.source !== 'string' ||
        !skill.source.trim() ||
        /[\u0000-\u001f\u007f]/.test(skill.source)
      ) {
        throw new Error(`Invalid source for ${skill.name}.`);
      }
      source = sanitizeReplayableSource(skill.source);
      if (!source) {
        throw new Error(`Invalid or non-replayable source for ${skill.name}.`);
      }
    }
    return {
      name: skill.name,
      ...(source ? {source} : {}),
      agentIds: [...agentIds].sort(),
      scope: skill.scope,
      mode: skill.mode,
    };
  });
  const declaredCells = new Set<string>();
  for (const skill of skills) {
    for (const agentId of skill.agentIds) {
      const cell = `${skill.name}\0${skill.scope}\0${agentId}`;
      if (declaredCells.has(cell)) {
        throw new Error(
          `Duplicate or conflicting declaration for ${skill.name} (${skill.scope}, ${agentId}).`,
        );
      }
      declaredCells.add(cell);
    }
  }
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
  const normalized = parseProfile(profile);
  await writeFile(temporaryPath, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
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
  const topologyGroups = new Map<string, typeof mutable>();
  const symlinkRealPaths = new Set(
    mutable
      .filter((installation) => installation.linkKind === 'symlink')
      .map((installation) => resolve(installation.realPath)),
  );
  for (const installation of mutable) {
    const source = sanitizeReplayableSource(installation.source) ?? '';
    const realPath = resolve(installation.realPath);
    const topology = symlinkRealPaths.has(realPath) ? `symlink:${realPath}` : 'copy';
    const key = [
      installation.skillName,
      installation.scope,
      source,
      topology,
    ].join('\0');
    topologyGroups.set(key, [...(topologyGroups.get(key) ?? []), installation]);
  }
  const skills: ProfileSkill[] = [...topologyGroups.values()]
    .map((installations) => {
      const first = installations[0]!;
      const source = sanitizeReplayableSource(first.source);
      return {
        name: first.skillName,
        ...(source ? {source} : {}),
        agentIds: [...new Set(installations.flatMap((item) => item.agentIds))].sort(),
        scope: first.scope,
        mode: installations.some((item) => item.linkKind === 'symlink')
          ? 'symlink'
          : 'copy',
      } satisfies ProfileSkill;
    })
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name) ||
        a.scope.localeCompare(b.scope) ||
        a.mode.localeCompare(b.mode) ||
        (a.source ?? '').localeCompare(b.source ?? '') ||
        a.agentIds.join('\0').localeCompare(b.agentIds.join('\0')),
    );
  const projectName = basename(inventory.environment.projectRoot) || 'skills-profile';
  return parseProfile({
    schemaVersion: 1,
    name: options.name ?? projectName,
    description: `Agent Skills desired state for ${projectName}.`,
    policy: {removeExtras: false, manageUserScope: scopes.includes('user')},
    skills,
  });
}
