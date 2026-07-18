import {createHash} from 'node:crypto';
import {lstat, readFile, readdir, realpath, stat} from 'node:fs/promises';
import {basename, join, relative, sep} from 'node:path';

import type {
  Diagnostic,
  SkillInstallation,
  SkillRoot,
} from '../../domain/types.js';
import {sanitizeReplayableSource} from '../../platform/redaction.js';
import {parseSkillManifest} from './frontmatter.js';

const SKIPPED_DIRECTORIES = new Set(['.git', 'node_modules', 'dist', 'vendor']);

interface ScanResult {
  installations: SkillInstallation[];
  diagnostics: Diagnostic[];
}

function stableId(...parts: string[]): string {
  return createHash('sha1').update(parts.join('\0')).digest('hex').slice(0, 16);
}

function diagnostic(input: Omit<Diagnostic, 'id'>): Diagnostic {
  return {
    id: stableId(input.code, input.path ?? '', input.skillName ?? '', input.message),
    ...input,
  };
}

function inventoryName(root: SkillRoot, path: string, skillName: string): string {
  if (root.kind !== 'plugin-cache') {
    return skillName;
  }

  const pathSegments = relative(root.path, path).split(sep).filter(Boolean);
  const skillsDirectoryIndex = pathSegments.lastIndexOf('skills');
  const pluginName =
    skillsDirectoryIndex >= 2
      ? pathSegments[skillsDirectoryIndex - 2]
      : undefined;

  return pluginName ? `${pluginName}:${skillName}` : skillName;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function scanSkillRoot(root: SkillRoot): Promise<ScanResult> {
  const installations: SkillInstallation[] = [];
  const diagnostics: Diagnostic[] = [];

  if (!root.exists || !root.readable) {
    if (root.exists && !root.readable) {
      diagnostics.push(
        diagnostic({
          code: 'root-unreadable',
          severity: 'error',
          message: 'Skill root exists but is not readable.',
          path: root.path,
          skillName: undefined,
        }),
      );
    }
    return {installations, diagnostics};
  }

  async function visitDirectory(path: string, depth: number, ancestors: Set<string>) {
    let resolvedPath: string;
    try {
      resolvedPath = await realpath(path);
    } catch {
      diagnostics.push(
        diagnostic({
          code: 'broken-symlink',
          severity: 'error',
          message: 'Unable to resolve directory or symbolic link.',
          path,
          skillName: undefined,
        }),
      );
      return;
    }

    if (ancestors.has(resolvedPath)) {
      diagnostics.push(
        diagnostic({
          code: 'symlink-cycle',
          severity: 'error',
          message: 'Symbolic-link cycle detected while scanning.',
          path,
          skillName: undefined,
        }),
      );
      return;
    }

    const manifestPath = join(path, 'SKILL.md');
    if (await exists(manifestPath)) {
      try {
        const [content, directoryStat, manifestStat] = await Promise.all([
          readFile(manifestPath, 'utf8'),
          lstat(path),
          stat(manifestPath),
        ]);
        const manifest = parseSkillManifest(content);
        const directoryName = basename(path);
        const skillName = manifest.name ?? directoryName;
        const qualifiedInventoryName = inventoryName(root, path, skillName);
        const itemDiagnostics: Diagnostic[] = manifest.errors.map((message) =>
          diagnostic({
            code: 'invalid-manifest',
            severity: 'error',
            message,
            path: manifestPath,
            skillName: qualifiedInventoryName,
          }),
        );

        if (manifest.name && manifest.name !== directoryName) {
          itemDiagnostics.push(
            diagnostic({
              code: 'name-directory-mismatch',
              severity: 'warning',
              message: `Manifest name "${manifest.name}" does not match directory "${directoryName}".`,
              path: manifestPath,
              skillName: qualifiedInventoryName,
            }),
          );
        }

        installations.push({
          id: stableId(root.id, path),
          skillName,
          inventoryName: qualifiedInventoryName,
          directoryName,
          description: manifest.description ?? 'No description available.',
          manifestPath,
          path,
          realPath: resolvedPath,
          scope: root.scope,
          rootKind: root.kind,
          agentIds: root.agentIds,
          linkKind: directoryStat.isSymbolicLink() ? 'symlink' : 'directory',
          mutable: root.mutable && root.writable,
          source: sanitizeReplayableSource(manifest.source),
          modifiedAtMs: manifestStat.mtimeMs,
          isEffective: true,
          diagnostics: itemDiagnostics,
        });
        diagnostics.push(...itemDiagnostics);
      } catch (error) {
        diagnostics.push(
          diagnostic({
            code: 'manifest-unreadable',
            severity: 'error',
            message: error instanceof Error ? error.message : 'Unable to read SKILL.md.',
            path: manifestPath,
            skillName: inventoryName(root, path, basename(path)),
          }),
        );
      }

      return;
    }

    if (depth >= root.maxDepth) {
      return;
    }

    let entries;
    try {
      entries = await readdir(path, {withFileTypes: true});
    } catch (error) {
      diagnostics.push(
        diagnostic({
          code: 'directory-unreadable',
          severity: 'error',
          message: error instanceof Error ? error.message : 'Unable to read directory.',
          path,
          skillName: undefined,
        }),
      );
      return;
    }

    const nextAncestors = new Set(ancestors).add(resolvedPath);
    await Promise.all(
      entries
        .filter(
          (entry) =>
            !SKIPPED_DIRECTORIES.has(entry.name) &&
            !root.excludedDirectoryNames.includes(entry.name),
        )
        .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
        .map((entry) => visitDirectory(join(path, entry.name), depth + 1, nextAncestors)),
    );
  }

  await visitDirectory(root.path, 0, new Set());
  installations.sort(
    (a, b) =>
      (a.inventoryName ?? a.skillName).localeCompare(b.inventoryName ?? b.skillName) ||
      a.path.localeCompare(b.path),
  );
  return {installations, diagnostics};
}

export async function scanSkillRoots(roots: SkillRoot[]): Promise<ScanResult> {
  const results = await Promise.all(roots.map(scanSkillRoot));
  return {
    installations: results.flatMap((result) => result.installations),
    diagnostics: results.flatMap((result) => result.diagnostics),
  };
}
