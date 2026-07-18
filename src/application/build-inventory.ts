import {createHash} from 'node:crypto';

import {resolveAgentRegistry} from '../adapters/filesystem/agent-registry.js';
import {scanSkillRoots} from '../adapters/filesystem/skill-scanner.js';
import {enrichInstallationsFromSkillsLocks} from '../adapters/filesystem/skills-lock.js';
import type {
  Diagnostic,
  Inventory,
  SkillGroup,
  SkillInstallation,
} from '../domain/types.js';
import {detectEnvironment} from '../platform/environment.js';

function stableId(...parts: string[]): string {
  return createHash('sha1').update(parts.join('\0')).digest('hex').slice(0, 16);
}

function diagnostic(input: Omit<Diagnostic, 'id'>): Diagnostic {
  return {id: stableId(input.code, input.path ?? '', input.message), ...input};
}

function inventoryName(installation: SkillInstallation): string {
  return installation.inventoryName ?? installation.skillName;
}

function markEffectiveInstallations(installations: SkillInstallation[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const byAgentAndName = new Map<string, SkillInstallation[]>();

  for (const installation of installations) {
    for (const agentId of installation.agentIds) {
      const key = `${agentId}:${inventoryName(installation)}`;
      byAgentAndName.set(key, [...(byAgentAndName.get(key) ?? []), installation]);
    }
  }

  for (const [key, matches] of byAgentAndName) {
    const projectMatches = matches.filter((item) => item.scope === 'project');
    const effective = projectMatches.length > 0 ? projectMatches : matches;

    for (const installation of matches) {
      installation.isEffective = effective.includes(installation);
    }

    const uniqueEffectivePaths = new Set(effective.map((item) => item.realPath));
    if (uniqueEffectivePaths.size > 1) {
      const skillName = matches[0] ? inventoryName(matches[0]) : undefined;
      diagnostics.push(
        diagnostic({
          code: 'duplicate-effective-skill',
          severity: 'warning',
          message: `${key} resolves to ${uniqueEffectivePaths.size} different physical copies.`,
          path: effective[0]?.path,
          skillName,
        }),
      );
    }

    if (projectMatches.length > 0 && matches.some((item) => item.scope === 'user')) {
      const skillName = matches[0] ? inventoryName(matches[0]) : undefined;
      diagnostics.push(
        diagnostic({
          code: 'project-shadows-user',
          severity: 'info',
          message: `${key} uses the project installation instead of the user installation.`,
          path: projectMatches[0]?.path,
          skillName,
        }),
      );
    }
  }

  return diagnostics;
}

function groupSkills(installations: SkillInstallation[]): SkillGroup[] {
  const grouped = new Map<string, SkillInstallation[]>();

  for (const installation of installations) {
    const name = inventoryName(installation);
    grouped.set(name, [
      ...(grouped.get(name) ?? []),
      installation,
    ]);
  }

  return [...grouped.entries()]
    .map(([name, matches]) => {
      const diagnostics = matches.flatMap((item) => item.diagnostics);
      return {
        name,
        description: matches.find((item) => item.description)?.description ?? 'No description available.',
        installations: matches.sort((a, b) => a.path.localeCompare(b.path)),
        agentIds: [...new Set(matches.flatMap((item) => item.agentIds))].sort(),
        scopes: [...new Set(matches.map((item) => item.scope))].sort(),
        errorCount: diagnostics.filter((item) => item.severity === 'error').length,
        warningCount: diagnostics.filter((item) => item.severity === 'warning').length,
      } satisfies SkillGroup;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function buildInventory(options: {
  cwd?: string;
  homeDir?: string;
  runtimeEnvironment?: NodeJS.ProcessEnv;
} = {}): Promise<Inventory> {
  const inheritedEnvironment: NodeJS.ProcessEnv =
    options.runtimeEnvironment ?? (options.homeDir ? {} : process.env);
  const homeDir = inheritedEnvironment.HOME ?? options.homeDir;
  const environment = await detectEnvironment({
    ...(options.cwd ? {cwd: options.cwd} : {}),
    ...(homeDir ? {homeDir} : {}),
  });
  const runtimeEnvironment: NodeJS.ProcessEnv = {
    ...inheritedEnvironment,
    HOME: inheritedEnvironment.HOME ?? environment.homeDir,
  };
  const {agents, roots} = await resolveAgentRegistry(environment, runtimeEnvironment);
  const scanResult = await scanSkillRoots(roots);
  await enrichInstallationsFromSkillsLocks(scanResult.installations, environment, {
    ...(runtimeEnvironment.XDG_STATE_HOME
      ? {XDG_STATE_HOME: runtimeEnvironment.XDG_STATE_HOME}
      : {}),
  });
  const relationshipDiagnostics = markEffectiveInstallations(scanResult.installations);
  const diagnostics = [...scanResult.diagnostics, ...relationshipDiagnostics].sort((a, b) => {
    const rank = {error: 0, warning: 1, info: 2};
    return rank[a.severity] - rank[b.severity] || a.message.localeCompare(b.message);
  });
  const skills = groupSkills(scanResult.installations);

  return {
    environment,
    agents,
    roots,
    installations: scanResult.installations,
    skills,
    diagnostics,
    stats: {
      skillCount: skills.length,
      installationCount: scanResult.installations.length,
      detectedAgentCount: agents.filter((agent) => agent.detected).length,
      scannedRootCount: roots.filter((root) => root.exists && root.readable).length,
      errorCount: diagnostics.filter((item) => item.severity === 'error').length,
      warningCount: diagnostics.filter((item) => item.severity === 'warning').length,
    },
    scannedAt: new Date().toISOString(),
  };
}
