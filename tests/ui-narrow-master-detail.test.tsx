import {PassThrough, Writable} from 'node:stream';
import {stripVTControlCharacters} from 'node:util';

import React from 'react';
import {render} from 'ink';
import {afterEach, describe, expect, it} from 'vitest';

import type {OperationRecord} from '../src/domain/operations.js';
import type {ProfileDiff, SkillsProfile} from '../src/domain/profile.js';
import type {Diagnostic, Inventory, SkillInstallation} from '../src/domain/types.js';
import {App, type AppInitialData} from '../src/ui/App.js';
import type {PageId} from '../src/ui/view-model.js';

class TestOutput extends Writable {
  columns = 80;
  rows = 24;
  isTTY = true;
  readonly frames: string[] = [];

  override _write(
    chunk: string | Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ) {
    const frame = stripVTControlCharacters(chunk.toString());
    if (frame.trim()) {
      this.frames.push(frame);
    }
    callback();
  }
}

class TestInput extends PassThrough {
  isTTY = true;
  isRaw = false;

  setRawMode(value: boolean) {
    this.isRaw = value;
    return this;
  }

  ref() {
    return this;
  }

  unref() {
    return this;
  }
}

const mounted: Array<ReturnType<typeof render>> = [];

afterEach(async () => {
  for (const instance of mounted.splice(0)) {
    instance.unmount();
    await instance.waitUntilExit();
  }
});

function diagnostic(): Diagnostic {
  return {
    id: 'local-fixable',
    code: 'name-directory-mismatch',
    severity: 'warning',
    message: 'Directory name does not match the declared Skill name.',
    path: '/project/.agents/skills/wrong/SKILL.md',
    skillName: 'managed-skill',
  };
}

function initialData(): AppInitialData {
  const issue = diagnostic();
  const managedInstallation: SkillInstallation = {
    id: 'managed-installation',
    skillName: 'managed-skill',
    directoryName: 'managed-skill',
    description: 'A managed Skill with enough detail to verify the narrow detail view.',
    manifestPath: '/home/test/.codex/plugins/cache/demo/managed-skill/SKILL.md',
    path: '/home/test/.codex/plugins/cache/demo/managed-skill',
    realPath: '/home/test/.codex/plugins/cache/demo/managed-skill',
    scope: 'user',
    rootKind: 'plugin-cache',
    agentIds: ['codex'],
    linkKind: 'directory',
    mutable: false,
    source: 'github:example/managed-skills',
    modifiedAtMs: 0,
    isEffective: true,
    diagnostics: [],
  };
  const projectRoot = {
    id: 'codex-project',
    path: '/project/.agents/skills',
    scope: 'project' as const,
    kind: 'agent' as const,
    agentIds: ['codex'],
    exists: true,
    readable: true,
    writable: true,
    mutable: true,
    maxDepth: 1,
    excludedDirectoryNames: [],
  };
  const inventory: Inventory = {
    environment: {
      cwd: '/project',
      projectRoot: '/project',
      homeDir: '/home/test',
      platform: 'linux',
      release: 'test',
      isWsl: false,
      nodeVersion: 'v24.0.0',
    },
    agents: [
      {
        id: 'codex',
        displayName: 'Codex',
        detected: true,
        detectionReasons: [
          'Detected by executable and project configuration.',
          'Uses the shared project Agent Skills root.',
        ],
        roots: [projectRoot],
      },
    ],
    roots: [projectRoot],
    installations: [managedInstallation],
    skills: [
      {
        name: 'managed-skill',
        description: managedInstallation.description,
        installations: [managedInstallation],
        agentIds: ['codex'],
        scopes: ['user'],
        errorCount: 0,
        warningCount: 0,
      },
    ],
    diagnostics: [issue],
    stats: {
      skillCount: 1,
      installationCount: 1,
      detectedAgentCount: 1,
      scannedRootCount: 1,
      errorCount: 0,
      warningCount: 1,
    },
    scannedAt: '2026-07-18T00:00:00.000Z',
  };

  const profile: SkillsProfile = {
    schemaVersion: 1,
    name: 'blocked-profile',
    policy: {removeExtras: false, manageUserScope: false},
    skills: [
      {
        name: 'managed-skill',
        source: 'github:example/managed-skills',
        agentIds: ['codex'],
        scope: 'project',
        mode: 'symlink',
      },
    ],
  };
  const profileDiff: ProfileDiff = {
    profile,
    entries: [
      {
        id: 'blocked-entry',
        status: 'mode-unknown',
        skillName: 'managed-skill',
        scope: 'project',
        expected: profile.skills[0],
        actual: [],
        missingAgentIds: [],
        modeMismatchAgentIds: [],
        modeUnknownAgentIds: ['codex'],
        sourceMismatchAgentIds: [],
        sourceUnknownAgentIds: [],
        actionableAgentIds: [],
        blockedAgentIds: ['codex'],
        message: 'Cannot prove symlink mode from a single logical target for: codex.',
      },
    ],
    summary: {
      satisfied: 0,
      missing: 0,
      modeMismatch: 0,
      modeUnknown: 1,
      sourceMismatch: 0,
      sourceUnknown: 0,
      extra: 0,
    },
    hasDrift: true,
    hasActionableChanges: false,
    hasBlockedChanges: true,
    hasChanges: false,
  };
  const historyRecord: OperationRecord = {
    schemaVersion: 1,
    id: 'legacy-operation',
    kind: 'update',
    status: 'succeeded',
    startedAt: '2026-07-18T00:00:00.000Z',
    finishedAt: '2026-07-18T00:00:01.000Z',
    command: 'npx skills update managed-skill',
    cwd: '/project',
    skillNames: ['managed-skill'],
    agentIds: ['codex'],
    scope: 'project',
    snapshotId: 'legacy-snapshot',
    snapshotPhase: 'finalized',
    exitCode: 0,
    verificationStatus: 'verified',
    verificationMessages: [],
    logs: [],
    error: undefined,
  };

  return {
    inventory,
    historyRecords: [historyRecord],
    profileState: {
      status: 'loaded',
      path: '/project/skills-profile.json',
      profile,
      diff: profileDiff,
    },
    fixableDiagnosticIds: new Set([issue.id]),
  };
}

function duplicateDiagnosticData(): AppInitialData {
  const data = initialData();
  const message = 'Description is 1280 characters; maximum is 1024.';
  const local: Diagnostic = {
    id: 'local-description',
    code: 'invalid-manifest',
    severity: 'error',
    message,
    path: '/project/.agents/skills/local-skill/SKILL.md',
    skillName: 'local-skill',
  };
  const upstream: Diagnostic = {
    id: 'upstream-description',
    code: 'invalid-manifest',
    severity: 'error',
    message,
    path: '/home/test/.codex/plugins/cache/demo/managed-skill/SKILL.md',
    skillName: 'managed-skill',
  };
  const managedInstallation = data.inventory.installations[0]!;
  managedInstallation.diagnostics = [upstream];
  data.inventory.diagnostics = [local, upstream];
  data.inventory.stats.errorCount = 2;
  data.inventory.stats.warningCount = 0;
  data.fixableDiagnosticIds = new Set();
  return data;
}

function assertBoundedFrame(frame: string) {
  const lines = frame.split('\n');
  expect(lines.length).toBeLessThanOrEqual(24);
  for (const line of lines) {
    expect(Array.from(line).length).toBeLessThanOrEqual(80);
  }
}

async function waitForFrame(
  output: TestOutput,
  startIndex: number,
  predicate: (frame: string) => boolean,
): Promise<string> {
  const deadline = Date.now() + 1_500;
  while (Date.now() < deadline) {
    const frame = output.frames.slice(startIndex).find(predicate);
    if (frame) {
      return frame;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for frame. Last frame:\n${output.frames.at(-1) ?? '<none>'}`);
}

async function initialPageFrame(
  page: PageId,
  data: AppInitialData,
  marker: string,
): Promise<string> {
  const stdout = new TestOutput();
  const instance = render(<App initialData={data} initialPage={page} />, {
    stdout: stdout as unknown as NodeJS.WriteStream,
    stdin: new TestInput() as unknown as NodeJS.ReadStream,
    stderr: new TestOutput() as unknown as NodeJS.WriteStream,
    debug: true,
    interactive: true,
    patchConsole: false,
  });
  mounted.push(instance);
  await instance.waitUntilRenderFlush();
  return waitForFrame(stdout, 0, (frame) => frame.includes(marker));
}

async function exercisePage(input: {
  page: PageId;
  listMarker: string;
  detailMarker: string;
  detailReason: string;
  detailFooterMarker?: string;
  hiddenFooterMarker?: string;
  openKey?: '\r' | '\t';
  data?: AppInitialData;
}) {
  const stdout = new TestOutput();
  const stdin = new TestInput();
  const instance = render(
    <App initialData={input.data ?? initialData()} initialPage={input.page} />,
    {
      stdout: stdout as unknown as NodeJS.WriteStream,
      stdin: stdin as unknown as NodeJS.ReadStream,
      stderr: new TestOutput() as unknown as NodeJS.WriteStream,
      debug: true,
      interactive: true,
      patchConsole: false,
    },
  );
  mounted.push(instance);
  await instance.waitUntilRenderFlush();

  const listFrame = await waitForFrame(
    stdout,
    0,
    (frame) => frame.includes(input.listMarker) && frame.includes('enter details'),
  );
  expect(listFrame).not.toContain(input.detailMarker);
  assertBoundedFrame(listFrame);

  const detailStart = stdout.frames.length;
  stdin.write(input.openKey ?? '\r');
  const detailFrame = await waitForFrame(
    stdout,
    detailStart,
    (frame) =>
      frame.includes(input.detailMarker) &&
      frame.includes(input.detailReason) &&
      frame.includes('esc back'),
  );
  expect(detailFrame).not.toContain('enter details');
  if (input.detailFooterMarker) {
    expect(detailFrame).toContain(input.detailFooterMarker);
  }
  if (input.hiddenFooterMarker) {
    expect(detailFrame).not.toContain(input.hiddenFooterMarker);
  }
  assertBoundedFrame(detailFrame);

  const backStart = stdout.frames.length;
  stdin.write('\u001B');
  const backFrame = await waitForFrame(
    stdout,
    backStart,
    (frame) => frame.includes(input.listMarker) && frame.includes('enter details'),
  );
  expect(backFrame).not.toContain(input.detailMarker);
  assertBoundedFrame(backFrame);
}

describe('80x24 narrow master/detail Ink flow', () => {
  it('distinguishes identical local and upstream diagnostics without overflowing', async () => {
    const data = duplicateDiagnosticData();
    const dashboard = await initialPageFrame('dashboard', data, '[upstream]');
    expect(dashboard).toContain('[local] Skill local-skill');
    expect(dashboard).toContain('[upstream] Skill managed-skill');
    expect(dashboard.match(/Description is 1280 characters; maximum is 1024\./g)).toHaveLength(2);
    assertBoundedFrame(dashboard);

    const doctor = await initialPageFrame('doctor', data, '[upstream] [managed]');
    expect(doctor).toContain('[local] [manual] Skill local-skill');
    expect(doctor).toContain('[upstream] [managed] Skill managed-skill');
    expect(doctor.match(/Description is 1280 characters; maximum is 1024\./g)).toHaveLength(2);
    assertBoundedFrame(doctor);
  });

  it('warns against editing plugin-cache files and keeps the finding an error', async () => {
    const data = duplicateDiagnosticData();
    data.inventory.diagnostics = [data.inventory.diagnostics[1]!];
    data.inventory.stats.errorCount = 1;
    await exercisePage({
      page: 'doctor',
      listMarker: '[upstream] [managed]',
      detailMarker: 'ERROR · invalid-manifest',
      detailReason: 'do not edit cached files',
      hiddenFooterMarker: 'f fix',
      data,
    });
  });

  it('opens managed Skill source and ownership details with Tab, then returns', async () => {
    await exercisePage({
      page: 'skills',
      listMarker: 'Skills (1)',
      detailMarker: 'Owner   managed upstream',
      detailReason: '[managed upstream]',
      hiddenFooterMarker: 'u/d change',
      openKey: '\t',
    });
  });

  it('opens Agent detection and root details, then returns', async () => {
    await exercisePage({
      page: 'agents',
      listMarker: 'Known agents',
      detailMarker: 'Codex · detected',
      detailReason: 'Detected by executable and project configuration.',
    });
  });

  it('opens Doctor code/path details and keeps the executable fix action', async () => {
    await exercisePage({
      page: 'doctor',
      listMarker: 'Diagnostics (1)',
      detailMarker: 'WARNING · name-directory-mismatch',
      detailReason: 'Auto-fix available · press f',
      detailFooterMarker: 'f fix',
    });
  });

  it('opens blocked Profile drift reasoning without exposing apply', async () => {
    await exercisePage({
      page: 'profiles',
      listMarker: 'mode-unknown',
      detailMarker: 'MODE-UNKNOWN',
      detailReason: 'Cannot prove symlink mode',
      hiddenFooterMarker: 'p apply',
    });
  });

  it('opens legacy History details while keeping restore unavailable', async () => {
    await exercisePage({
      page: 'history',
      listMarker: 'legacy · restore unavailable',
      detailMarker: 'Snapshot legacy-snapshot',
      detailReason: 'Legacy snapshot has no verified post-state; automatic restore is disabled.',
      hiddenFooterMarker: 'z restore',
    });
  });

  it('keeps restore available in verified Snapshot v2 History details', async () => {
    const data = initialData();
    data.historyRecords = data.historyRecords?.map((record) => ({
      ...record,
      restoreSafety: 'verified-v2',
      restoreSafetyMessage: 'Verified Snapshot v2 is eligible for conflict-checked restore.',
    }));
    await exercisePage({
      page: 'history',
      listMarker: 'v2 · restore ready',
      detailMarker: 'SUCCEEDED · update',
      detailReason: 'Snapshot legacy-snapshot',
      detailFooterMarker: 'z restore',
      data,
    });
  });
});
