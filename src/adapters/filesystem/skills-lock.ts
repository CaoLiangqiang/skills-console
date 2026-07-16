import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

import type {EnvironmentInfo, Scope, SkillInstallation} from '../../domain/types.js';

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

export async function enrichInstallationsFromSkillsLocks(
  installations: SkillInstallation[],
  environment: EnvironmentInfo,
): Promise<void> {
  const lockPaths: Record<Scope, string> = {
    project: join(environment.projectRoot, 'skills-lock.json'),
    user: process.env.XDG_STATE_HOME
      ? join(process.env.XDG_STATE_HOME, 'skills', '.skill-lock.json')
      : join(environment.homeDir, '.agents', '.skill-lock.json'),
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
    installation.source = optionalString(entry.sourceUrl) ?? optionalString(entry.source);
  }
}
