import {access, readFile, stat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {delimiter, dirname, join, parse, resolve} from 'node:path';
import {homedir, platform, release} from 'node:os';

import type {EnvironmentInfo} from '../domain/types.js';

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function findProjectRoot(cwd: string): Promise<string> {
  let cursor = resolve(cwd);
  const filesystemRoot = parse(cursor).root;

  while (true) {
    if (await pathExists(join(cursor, '.git'))) {
      return cursor;
    }

    if (cursor === filesystemRoot) {
      return resolve(cwd);
    }

    cursor = dirname(cursor);
  }
}

async function detectWsl(currentPlatform: NodeJS.Platform): Promise<boolean> {
  if (currentPlatform !== 'linux') {
    return false;
  }

  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) {
    return true;
  }

  try {
    const version = await readFile('/proc/version', 'utf8');
    return /microsoft|wsl/i.test(version);
  } catch {
    return false;
  }
}

export async function executableExists(
  executable: string,
  pathValue = process.env.PATH ?? '',
): Promise<boolean> {
  const extensions = platform() === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];

  for (const segment of pathValue.split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      try {
        await access(join(segment, `${executable}${extension}`), constants.X_OK);
        return true;
      } catch {
        // Continue searching the remaining PATH entries.
      }
    }
  }

  return false;
}

export async function detectEnvironment(options: {
  cwd?: string;
  homeDir?: string;
} = {}): Promise<EnvironmentInfo> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const currentPlatform = platform();

  return {
    cwd,
    projectRoot: await findProjectRoot(cwd),
    homeDir: resolve(options.homeDir ?? homedir()),
    platform: currentPlatform,
    release: release(),
    isWsl: await detectWsl(currentPlatform),
    nodeVersion: process.version,
    npxAvailable: await executableExists('npx'),
  };
}
