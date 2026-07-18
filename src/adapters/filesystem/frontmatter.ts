import {parseDocument} from 'yaml';

import type {SkillManifest} from '../../domain/types.js';

const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function sourceFromMetadata(metadata: Record<string, unknown>): string | undefined {
  const candidates = [
    metadata.source,
    metadata.repository,
    metadata.sourceUrl,
    metadata['source-url'],
  ];
  return candidates.map(optionalString).find(Boolean);
}

export function parseSkillManifest(content: string): SkillManifest {
  const empty: SkillManifest = {
    name: undefined,
    description: undefined,
    license: undefined,
    compatibility: undefined,
    allowedTools: undefined,
    metadata: {},
    source: undefined,
    valid: false,
    errors: [],
  };
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);

  if (!match?.[1]) {
    return {...empty, errors: ['Missing YAML frontmatter delimited by --- lines.']};
  }

  const document = parseDocument(match[1], {logLevel: 'silent', prettyErrors: true});
  const parseErrors = document.errors.map((error) => error.message);
  const value = document.toJS() as unknown;

  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {
      ...empty,
      errors: [...parseErrors, 'Frontmatter must be a YAML mapping.'],
    };
  }

  const record = value as Record<string, unknown>;
  const metadata =
    record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
      ? (record.metadata as Record<string, unknown>)
      : {};
  const name = optionalString(record.name);
  const description = optionalString(record.description);
  const errors = [...parseErrors];

  if (!name) {
    errors.push('Missing required name field.');
  } else if (!NAME_PATTERN.test(name) || name.length > 64) {
    errors.push('Name must be 1-64 lowercase letters, numbers, or hyphen-separated words.');
  }

  if (!description) {
    errors.push('Missing required description field.');
  } else if (description.length > 1024) {
    errors.push(
      `Description is ${description.length} characters; maximum is 1024.`,
    );
  }

  return {
    name,
    description,
    license: optionalString(record.license),
    compatibility: optionalString(record.compatibility),
    allowedTools: optionalString(record['allowed-tools']),
    metadata,
    source:
      optionalString(record.source) ??
      optionalString(record.repository) ??
      sourceFromMetadata(metadata),
    valid: errors.length === 0,
    errors,
  };
}
