import {join, resolve} from 'node:path';

export function resolveDataRoot(homeDir: string, override?: string): string {
  if (override) {
    return resolve(override);
  }
  const xdgDataHome = process.env.XDG_DATA_HOME;
  return xdgDataHome
    ? resolve(xdgDataHome, 'skills-console')
    : resolve(homeDir, '.local', 'share', 'skills-console');
}

export function historyDirectory(dataRoot: string): string {
  return join(dataRoot, 'history');
}

export function backupsDirectory(dataRoot: string): string {
  return join(dataRoot, 'backups');
}
