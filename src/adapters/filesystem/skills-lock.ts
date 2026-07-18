import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

import type {EnvironmentInfo, Scope, SkillInstallation} from '../../domain/types.js';
import {sanitizeReplayableSource} from '../../platform/redaction.js';

interface LockEntry {
  source?: unknown;
  sourceUrl?: unknown;
  sourceType?: unknown;
  skillPath?: unknown;
  skillFolderHash?: unknown;
  computedHash?: unknown;
}

interface SkillsLock {
  version?: unknown;
  skills?: Record<string, LockEntry>;
}

export interface SkillsLockEnvironment {
  XDG_STATE_HOME?: string;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

async function readLock(path: string): Promise<Map<string, LockEntry>> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as SkillsLock;
    if (!parsed.skills || typeof parsed.skills !== 'object') {
      return new Map();
    }
    return new Map(Object.entries(parsed.skills));
  } catch {
    return new Map();
  }
}

export function skillsLockPath(
  environment: EnvironmentInfo,
  scope: Scope,
  environmentOverrides: SkillsLockEnvironment = {},
): string {
  if (scope === 'project') {
    return join(environment.projectRoot, 'skills-lock.json');
  }
  const xdgStateHome = environmentOverrides.XDG_STATE_HOME ?? process.env.XDG_STATE_HOME;
  return xdgStateHome
    ? join(xdgStateHome, 'skills', '.skill-lock.json')
    : join(environment.homeDir, '.agents', '.skill-lock.json');
}

export async function readSkillSourceFromLock(
  environment: EnvironmentInfo,
  scope: Scope,
  skillName: string,
  environmentOverrides: SkillsLockEnvironment = {},
): Promise<string | undefined> {
  const entry = (await readLock(skillsLockPath(environment, scope, environmentOverrides))).get(
    skillName,
  );
  return entry
    ? sanitizeReplayableSource(
        optionalString(entry.sourceUrl) ?? optionalString(entry.source),
      )
    : undefined;
}

export async function enrichInstallationsFromSkillsLocks(
  installations: SkillInstallation[],
  environment: EnvironmentInfo,
  environmentOverrides: SkillsLockEnvironment = {},
): Promise<void> {
  const lockPaths: Record<Scope, string> = {
    project: skillsLockPath(environment, 'project', environmentOverrides),
    user: skillsLockPath(environment, 'user', environmentOverrides),
  };
  const [projectLock, userLock] = await Promise.all([
    readLock(lockPaths.project),
    readLock(lockPaths.user),
  ]);
  const locks: Record<Scope, Map<string, LockEntry>> = {
    project: projectLock,
    user: userLock,
  };

  for (const installation of installations) {
    if (!installation.mutable || installation.source) {
      continue;
    }
    const entry = locks[installation.scope].get(installation.skillName);
    if (!entry) {
      continue;
    }
    installation.source = sanitizeReplayableSource(
      optionalString(entry.sourceUrl) ?? optionalString(entry.source),
    );
  }
}
