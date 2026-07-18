import {describe, expect, it} from 'vitest';

import {parseSkillManifest} from '../src/adapters/filesystem/frontmatter.js';

describe('parseSkillManifest', () => {
  it('parses a valid Agent Skill manifest', () => {
    const manifest = parseSkillManifest(`---
name: code-review
description: Review code and explain actionable defects.
license: MIT
metadata:
  source: github.com/example/skills
---

# Code review
`);

    expect(manifest.valid).toBe(true);
    expect(manifest.name).toBe('code-review');
    expect(manifest.source).toBe('github.com/example/skills');
    expect(manifest.errors).toEqual([]);
  });

  it('reports missing frontmatter without throwing', () => {
    const manifest = parseSkillManifest('# No metadata');

    expect(manifest.valid).toBe(false);
    expect(manifest.errors[0]).toMatch(/Missing YAML frontmatter/);
  });

  it('reports invalid required fields', () => {
    const manifest = parseSkillManifest(`---
name: Invalid Name
description: ''
---
`);

    expect(manifest.valid).toBe(false);
    expect(manifest.errors).toHaveLength(2);
  });

  it('reports the actual description length without changing the invalid value', () => {
    const description = 'x'.repeat(1025);
    const manifest = parseSkillManifest(`---
name: too-long
description: ${description}
---
`);

    expect(manifest.valid).toBe(false);
    expect(manifest.description).toBe(description);
    expect(manifest.errors).toContain(
      'Description is 1025 characters; maximum is 1024.',
    );
  });
});
