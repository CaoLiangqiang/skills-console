import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {posix, win32} from 'node:path';

export interface SourceIdentityOptions {
  cwd: string;
  platform?: NodeJS.Platform;
}

function stripRepositorySuffix(path: string): string {
  return path.replace(/\/+$/, '').replace(/\.git$/i, '');
}

function localIdentity(source: string, options: SourceIdentityOptions): string | undefined {
  const platform = options.platform ?? process.platform;
  const pathApi = platform === 'win32' ? win32 : posix;
  const isWindowsAbsolute = /^[a-zA-Z]:[\\/]/.test(source);
  const resolved = pathApi.normalize(pathApi.resolve(options.cwd, source));
  const isExistingRelative =
    !/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(source) &&
    !source.startsWith('git@') &&
    existsSync(resolved);
  const isLocal =
    pathApi.isAbsolute(source) ||
    isWindowsAbsolute ||
    isExistingRelative ||
    source === '.' ||
    source === '..' ||
    source.startsWith('./') ||
    source.startsWith('../') ||
    source.startsWith('.\\') ||
    source.startsWith('..\\');
  if (!isLocal) {
    return undefined;
  }
  return `local:${platform === 'win32' ? resolved.toLowerCase() : resolved}`;
}

function githubShorthandIdentity(source: string): string | undefined {
  const normalized = source
    .replace(/^github:/i, '')
    .split('#', 1)[0]!
    .replace(/@[^/]+$/, '');
  const match = /^([^/:@]+)\/([^/@#]+?)(?:\.git)?(?:\/.*)?$/.exec(normalized);
  if (!match) {
    return undefined;
  }
  return `remote:github.com/${match[1]!.toLowerCase()}/${match[2]!.toLowerCase()}`;
}

function remoteIdentity(source: string): string | undefined {
  let value = source;
  const scp = /^git@([^:]+):(.+)$/.exec(value);
  if (scp) {
    value = `ssh://${scp[1]}/${scp[2]}`;
  } else if (/^gitlab:/i.test(value)) {
    value = `https://gitlab.com/${value.slice('gitlab:'.length)}`;
  }

  try {
    const url = new URL(value);
    if (url.protocol === 'file:') {
      return undefined;
    }
    const host = `${url.hostname.toLowerCase()}${url.port ? `:${url.port}` : ''}`;
    let pathname = stripRepositorySuffix(url.pathname);
    if (host === 'github.com') {
      const segments = pathname.split('/').filter(Boolean).slice(0, 2);
      if (segments.length === 2) {
        pathname = `/${segments.map((item) => item.toLowerCase()).join('/')}`;
      }
    } else if (host === 'gitlab.com') {
      pathname = pathname.replace(/\/-\/tree\/.*$/, '');
    }
    return `remote:${host}${pathname || '/'}`;
  } catch {
    return undefined;
  }
}

export function normalizeSkillSource(
  source: string,
  options: SourceIdentityOptions,
): string {
  const trimmed = source.trim();
  if (/^file:/i.test(trimmed)) {
    try {
      return localIdentity(fileURLToPath(trimmed), options) ?? `opaque:${trimmed}`;
    } catch {
      return `opaque:${trimmed}`;
    }
  }
  return (
    localIdentity(trimmed, options) ??
    githubShorthandIdentity(trimmed) ??
    remoteIdentity(trimmed) ??
    `opaque:${stripRepositorySuffix(trimmed)}`
  );
}

export function skillSourcesEqual(
  left: string,
  right: string,
  options: SourceIdentityOptions,
): boolean {
  return normalizeSkillSource(left, options) === normalizeSkillSource(right, options);
}
