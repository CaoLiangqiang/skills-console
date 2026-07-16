import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, describe, expect, it} from 'vitest';

import {enrichInstallationsFromSkillsLocks} from '../src/adapters/filesystem/skills-lock.js';
import type {EnvironmentInfo, SkillInstallation} from '../src/domain/types.js';

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, {recursive: true, force: true})));
});

describe('enrichInstallationsFromSkillsLocks', () => {
  it('adds source provenance to mutable user installations', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'skills-console-lock-'));
    temporaryPaths.push(homeDir);
    await mkdir(join(homeDir, '.agents'), {recursive: true});
    await writeFile(
      join(homeDir, '.agents/.skill-lock.json'),
      JSON.stringify({
        version: 3,
        skills: {
          'tracked-skill': {
            source: 'owner/repo',
            sourceUrl: 'https://github.com/owner/repo.git',
          },
        },
      }),
    );
    const installation = {
      skillName: 'tracked-skill',
      scope: 'user',
      mutable: true,
      source: undefined,
    } as SkillInstallation;
    const environment = {
      homeDir,
      projectRoot: join(homeDir, 'project'),
    } as EnvironmentInfo;

    await enrichInstallationsFromSkillsLocks([installation], environment);

    expect(installation.source).toBe('https://github.com/owner/repo.git');
  });
});
