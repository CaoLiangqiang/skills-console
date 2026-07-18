import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, describe, expect, it} from 'vitest';

import {runCliCommand, SKILLS_CONSOLE_VERSION} from '../src/cli-commands.js';

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, {recursive: true, force: true})));
});

async function fixture() {
  const homeDir = await mkdtemp(join(tmpdir(), 'skills-console-cli-home-'));
  const cwd = await mkdtemp(join(tmpdir(), 'skills-console-cli-project-'));
  temporaryPaths.push(homeDir, cwd);
  await mkdir(join(homeDir, '.codex'), {recursive: true});
  await mkdir(join(cwd, '.git'), {recursive: true});
  const skillPath = join(cwd, '.agents/skills/cli-skill');
  await mkdir(skillPath, {recursive: true});
  await writeFile(
    join(skillPath, 'SKILL.md'),
    `---\nname: cli-skill\ndescription: CLI fixture.\n---\n`,
  );
  return {homeDir, cwd, skillPath};
}

describe('non-interactive CLI', () => {
  it('prints inventory JSON', async () => {
    const {homeDir, cwd} = await fixture();
    let output = '';

    const code = await runCliCommand(['inventory', '--json'], {
      homeDir,
      cwd,
      writeOut: (value) => (output += value),
    });

    expect(code).toBe(0);
    expect(JSON.parse(output).skills[0].name).toBe('cli-skill');
  });

  it('exports a profile and returns exit code 2 when drift appears', async () => {
    const {homeDir, cwd, skillPath} = await fixture();
    const profilePath = join(cwd, 'custom-profile.json');
    let output = '';
    expect(
      await runCliCommand(['profile', 'export', profilePath], {
        homeDir,
        cwd,
        writeOut: (value) => (output += value),
      }),
    ).toBe(0);
    output = '';
    expect(
      await runCliCommand(['profile', 'diff', profilePath, '--json'], {
        homeDir,
        cwd,
        writeOut: (value) => (output += value),
      }),
    ).toBe(0);
    expect(JSON.parse(output).hasChanges).toBe(false);

    await rm(skillPath, {recursive: true, force: true});
    output = '';
    expect(
      await runCliCommand(['profile', 'diff', profilePath, '--json'], {
        homeDir,
        cwd,
        writeOut: (value) => (output += value),
      }),
    ).toBe(2);
    expect(JSON.parse(output).summary.missing).toBe(1);
  });

  it('reports blocked mode and unknown-source states in text and JSON profile summaries', async () => {
    const {homeDir, cwd} = await fixture();
    const profilePath = join(cwd, 'drift-profile.json');
    const profile = {
      schemaVersion: 1,
      name: 'cli-drift',
      policy: {removeExtras: false, manageUserScope: false},
      skills: [
        {
          name: 'cli-skill',
          source: 'owner/repo',
          agentIds: ['codex'],
          scope: 'project',
          mode: 'symlink',
        },
      ],
    };
    await writeFile(profilePath, `${JSON.stringify(profile, null, 2)}\n`);
    let output = '';

    expect(
      await runCliCommand(['profile', 'diff', profilePath], {
        homeDir,
        cwd,
        writeOut: (value) => (output += value),
      }),
    ).toBe(2);
    expect(output).toContain('mode unknown 1');
    expect(output).toContain('source-unknown');
    expect(output).toContain('Cannot prove symlink mode');
    expect(output).toContain('blocked yes');

    output = '';
    expect(
      await runCliCommand(['profile', 'diff', profilePath, '--json'], {
        homeDir,
        cwd,
        writeOut: (value) => (output += value),
      }),
    ).toBe(2);
    expect(JSON.parse(output).summary.modeUnknown).toBe(1);
    expect(JSON.parse(output).hasBlockedChanges).toBe(true);

    profile.skills[0]!.mode = 'copy';
    await writeFile(profilePath, `${JSON.stringify(profile, null, 2)}\n`);
    output = '';
    expect(
      await runCliCommand(['profile', 'diff', profilePath], {
        homeDir,
        cwd,
        writeOut: (value) => (output += value),
      }),
    ).toBe(2);
    expect(output).toContain('source unknown 1');
    expect(output).toContain('source-unknown');
  });

  it('prints version without scanning', async () => {
    let output = '';
    expect(
      await runCliCommand(['--version'], {writeOut: (value) => (output += value)}),
    ).toBe(0);
    expect(output.trim()).toBe(SKILLS_CONSOLE_VERSION);
  });
});
