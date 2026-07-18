import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, describe, expect, it} from 'vitest';

import {
  enrichInstallationsFromSkillsLocks,
  readSkillSourceFromLock,
} from '../src/adapters/filesystem/skills-lock.js';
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

  it('removes credentials instead of persisting replay-breaking placeholders', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'skills-console-lock-'));
    temporaryPaths.push(homeDir);
    const projectRoot = join(homeDir, 'project');
    await mkdir(projectRoot, {recursive: true});
    await writeFile(
      join(projectRoot, 'skills-lock.json'),
      JSON.stringify({
        version: 3,
        skills: {
          'tracked-skill': {
            sourceUrl:
              'https://user:super-secret@example.com/owner/repo.git?ref=main&token=top-secret&opaque=mystery-secret#access_token=fragment-secret&branch=main',
          },
          'redacted-skill': {sourceUrl: '***'},
          'path-token-skill': {
            sourceUrl: 'https://example.com/github_pat_path-secret/repo.git',
          },
          'encoded-path-token-skill': {
            sourceUrl: 'https://example.com/github%5Fpat%5Fencoded-secret/repo.git',
          },
          'fragment-bearer-skill': {
            sourceUrl: 'https://example.com/owner/repo.git#Bearer%20fragment-secret',
          },
          'query-bearer-skill': {
            sourceUrl: 'https://example.com/owner/repo.git?ref=Bearer+query-secret',
          },
          'scp-token-skill': {sourceUrl: 'token@host.example:owner/repo.git'},
          'scp-git-skill': {sourceUrl: 'git@host.example:owner/repo.git'},
          'windows-path-skill': {sourceUrl: 'C:\\Users\\dev\\skill-source'},
        },
      }),
    );
    const installation = {
      skillName: 'tracked-skill',
      scope: 'project',
      mutable: true,
      source: undefined,
    } as SkillInstallation;
    const environment = {homeDir, projectRoot} as EnvironmentInfo;

    await enrichInstallationsFromSkillsLocks([installation], environment);
    const source = await readSkillSourceFromLock(
      environment,
      'project',
      'tracked-skill',
    );
    const redactedSource = await readSkillSourceFromLock(
      environment,
      'project',
      'redacted-skill',
    );
    const pathTokenSource = await readSkillSourceFromLock(
      environment,
      'project',
      'path-token-skill',
    );
    const fragmentBearerSource = await readSkillSourceFromLock(
      environment,
      'project',
      'fragment-bearer-skill',
    );
    const encodedPathTokenSource = await readSkillSourceFromLock(
      environment,
      'project',
      'encoded-path-token-skill',
    );
    const queryBearerSource = await readSkillSourceFromLock(
      environment,
      'project',
      'query-bearer-skill',
    );
    const scpTokenSource = await readSkillSourceFromLock(
      environment,
      'project',
      'scp-token-skill',
    );
    const scpGitSource = await readSkillSourceFromLock(
      environment,
      'project',
      'scp-git-skill',
    );
    const windowsPathSource = await readSkillSourceFromLock(
      environment,
      'project',
      'windows-path-skill',
    );

    expect(source).toBe(
      'https://example.com/owner/repo.git?ref=main#branch=main',
    );
    expect(installation.source).toBe(source);
    expect(redactedSource).toBeUndefined();
    expect(pathTokenSource).toBeUndefined();
    expect(encodedPathTokenSource).toBeUndefined();
    expect(fragmentBearerSource).toBe(
      'https://example.com/owner/repo.git',
    );
    expect(queryBearerSource).toBeUndefined();
    expect(scpTokenSource).toBeUndefined();
    expect(scpGitSource).toBe('git@host.example:owner/repo.git');
    expect(windowsPathSource).toBe('C:\\Users\\dev\\skill-source');
    expect(source).not.toContain('super-secret');
    expect(source).not.toContain('top-secret');
    expect(source).not.toContain('mystery-secret');
    expect(source).not.toContain('fragment-secret');
    expect(source).not.toContain('***');
  });
});
