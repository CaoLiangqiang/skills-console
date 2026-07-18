export function redactSensitiveText(value: string): string {
  return value
    .replace(/(https?:\/\/)([^/@\s]+)@/gi, '$1***@')
    .replace(/([?&](?:token|access_token|auth|key)=)[^&\s]+/gi, '$1***')
    .replace(/(ghp_|github_pat_|glpat-)[a-zA-Z0-9_-]+/g, '$1***');
}

const REPLAYABLE_QUERY_PARAMETER =
  /^(?:ref|branch|tag|commit|sha|rev|revision|path|skill|skills|subdir|directory|folder)$/i;
const EMBEDDED_ACCESS_TOKEN =
  /(?:ghp_|github_pat_|glpat-)[a-zA-Z0-9_-]+|bearer(?:\s+|%20|\+)[a-zA-Z0-9._~-]+/i;

function containsEmbeddedAccessToken(value: string): boolean {
  if (EMBEDDED_ACCESS_TOKEN.test(value)) {
    return true;
  }
  try {
    return EMBEDDED_ACCESS_TOKEN.test(decodeURIComponent(value.replace(/\+/g, ' ')));
  } catch {
    return true;
  }
}

function removeSensitiveFragment(value: string): string {
  const hashIndex = value.indexOf('#');
  if (hashIndex < 0) {
    return value;
  }
  const base = value.slice(0, hashIndex);
  const fragment = value.slice(hashIndex + 1);
  if (containsEmbeddedAccessToken(fragment)) {
    return base;
  }
  if (!fragment.includes('=') && !fragment.includes('&')) {
    return value;
  }
  const parameters = new URLSearchParams(fragment);
  let changed = false;
  for (const key of [...parameters.keys()]) {
    if (!REPLAYABLE_QUERY_PARAMETER.test(key)) {
      parameters.delete(key);
      changed = true;
    }
  }
  if (!changed) {
    return value;
  }
  const sanitized = parameters.toString();
  return `${base}${sanitized ? `#${sanitized}` : ''}`;
}

function removeSensitiveQueryParameters(value: string): string {
  const hashIndex = value.indexOf('#');
  const hash = hashIndex >= 0 ? value.slice(hashIndex) : '';
  const withoutHash = hashIndex >= 0 ? value.slice(0, hashIndex) : value;
  const queryIndex = withoutHash.indexOf('?');
  if (queryIndex < 0) {
    return removeSensitiveFragment(value);
  }
  const base = withoutHash.slice(0, queryIndex);
  const parameters = new URLSearchParams(withoutHash.slice(queryIndex + 1));
  for (const key of [...parameters.keys()]) {
    if (!REPLAYABLE_QUERY_PARAMETER.test(key)) {
      parameters.delete(key);
    }
  }
  const query = parameters.toString();
  return removeSensitiveFragment(`${base}${query ? `?${query}` : ''}${hash}`);
}

function replayableOrUndefined(value: string): string | undefined {
  if (
    value.includes('***') ||
    containsEmbeddedAccessToken(value) ||
    (/^[^/@\s]+@[^:/\s]+:/.test(value) && !/^git@/i.test(value))
  ) {
    return undefined;
  }
  return value;
}

/**
 * Produces a credential-free source that is still suitable for a future
 * `skills add` invocation. Unlike display redaction, this never persists
 * placeholder text such as `***` as if it were a replayable credential.
 */
export function sanitizeReplayableSource(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) {
    return undefined;
  }
  const filesystemPath =
    trimmed.startsWith('/') ||
    trimmed.startsWith('~/') ||
    /^[a-z]:[\\/]/i.test(trimmed) ||
    /^\\\\/.test(trimmed);
  if (filesystemPath) {
    return /[?#]/.test(trimmed) ? undefined : replayableOrUndefined(trimmed);
  }

  try {
    const url = new URL(trimmed);
    if (/^(?:[^:]+\+)?https?:$/i.test(url.protocol)) {
      url.username = '';
    } else if (
      url.username &&
      !(
        (url.protocol === 'ssh:' || url.protocol === 'git+ssh:') &&
        url.username.toLowerCase() === 'git'
      )
    ) {
      return undefined;
    }
    url.password = '';
    for (const key of [...url.searchParams.keys()]) {
      if (!REPLAYABLE_QUERY_PARAMETER.test(key)) {
        url.searchParams.delete(key);
      }
    }
    return replayableOrUndefined(removeSensitiveFragment(url.toString()));
  } catch {
    const withoutHttpCredentials = trimmed.replace(
      /^((?:[a-z][a-z0-9+.-]*\+)?https?:\/\/)[^/@\s]+@/i,
      '$1',
    );
    return replayableOrUndefined(
      removeSensitiveQueryParameters(withoutHttpCredentials),
    );
  }
}
