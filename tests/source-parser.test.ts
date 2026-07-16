import {describe, expect, it} from 'vitest';

import {parseSourceSkills} from '../src/adapters/skills-cli/source-parser.js';

describe('parseSourceSkills', () => {
  it('parses the skills 1.5.17 list format and strips ANSI sequences', () => {
    const output = `\u001b[?25l│
◇  Available Skills
│
│    alpha-skill
│
│      First fixture description.
│
│    beta-skill
│
│      Second fixture description.

│
└  Use --skill <name> to install specific skills
`;

    expect(parseSourceSkills(output)).toEqual([
      {name: 'alpha-skill', description: 'First fixture description.'},
      {name: 'beta-skill', description: 'Second fixture description.'},
    ]);
  });

  it('returns an empty list for unknown output', () => {
    expect(parseSourceSkills('network error')).toEqual([]);
  });
});
