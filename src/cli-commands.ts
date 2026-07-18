import {resolve} from 'node:path';

import {buildInventory} from './application/build-inventory.js';
import {diffProfile} from './application/profile-diff.js';
import {
  defaultProfilePath,
  exportInventoryProfile,
  loadProfile,
  saveProfile,
} from './application/profile-store.js';
import {SKILLS_CONSOLE_VERSION} from './version.js';

export {SKILLS_CONSOLE_VERSION} from './version.js';

interface CliContext {
  cwd?: string;
  homeDir?: string;
  writeOut?: (value: string) => void;
  writeError?: (value: string) => void;
}

const help = `Skills Console ${SKILLS_CONSOLE_VERSION}

Usage:
  skills-console                         Open the interactive TUI
  skills-console inventory [--json]      Print local inventory
  skills-console --json                  Alias for inventory --json
  skills-console profile diff [path] [--json]
  skills-console profile export [path] [--include-user] [--json]
  skills-console profile validate [path]
  skills-console --version

Exit codes:
  0  Success / desired state satisfied
  1  Invalid command or runtime error
  2  Profile diff found actionable or blocked drift
`;

function positional(args: string[]): string[] {
  return args.filter((argument) => !argument.startsWith('-'));
}

export async function runCliCommand(
  args: string[],
  context: CliContext = {},
): Promise<number | undefined> {
  if (args.length === 0) {
    return undefined;
  }
  const writeOut = context.writeOut ?? ((value: string) => process.stdout.write(value));
  const writeError = context.writeError ?? ((value: string) => process.stderr.write(value));
  const cwd = resolve(context.cwd ?? process.cwd());
  const json = args.includes('--json');

  try {
    if (args[0] === '--help' || args[0] === 'help' || args[0] === '-h') {
      writeOut(help);
      return 0;
    }
    if (args[0] === '--version' || args[0] === '-v') {
      writeOut(`${SKILLS_CONSOLE_VERSION}\n`);
      return 0;
    }
    if (args[0] === '--json' || args[0] === 'inventory') {
      const inventory = await buildInventory({
        cwd,
        ...(context.homeDir ? {homeDir: context.homeDir} : {}),
      });
      if (json || args[0] === '--json') {
        writeOut(`${JSON.stringify(inventory, null, 2)}\n`);
      } else {
        writeOut(
          `Skills ${inventory.stats.skillCount} · installations ${inventory.stats.installationCount} · agents ${inventory.stats.detectedAgentCount} · errors ${inventory.stats.errorCount} · warnings ${inventory.stats.warningCount}\n`,
        );
      }
      return 0;
    }
    if (args[0] === 'profile') {
      const subcommand = args[1];
      const values = positional(args.slice(2));
      const path = resolve(cwd, values[0] ?? defaultProfilePath(cwd));
      if (subcommand === 'validate') {
        const profile = await loadProfile(path);
        writeOut(`Valid profile: ${profile.name} (${profile.skills.length} Skills)\n`);
        return 0;
      }
      if (subcommand === 'export') {
        const inventory = await buildInventory({
          cwd,
          ...(context.homeDir ? {homeDir: context.homeDir} : {}),
        });
        const profile = exportInventoryProfile(inventory, {
          scopes: args.includes('--include-user') ? ['project', 'user'] : ['project'],
        });
        await saveProfile(path, profile);
        if (json) {
          writeOut(`${JSON.stringify({path, profile}, null, 2)}\n`);
        } else {
          writeOut(`Exported ${profile.skills.length} Skill declaration(s) to ${path}\n`);
        }
        return 0;
      }
      if (subcommand === 'diff') {
        const [inventory, profile] = await Promise.all([
          buildInventory({
            cwd,
            ...(context.homeDir ? {homeDir: context.homeDir} : {}),
          }),
          loadProfile(path),
        ]);
        const diff = diffProfile(profile, inventory);
        if (json) {
          writeOut(`${JSON.stringify({path, ...diff}, null, 2)}\n`);
        } else {
          writeOut(
            `${profile.name}: satisfied ${diff.summary.satisfied}, missing ${diff.summary.missing}, mode mismatch ${diff.summary.modeMismatch}, mode unknown ${diff.summary.modeUnknown}, source mismatch ${diff.summary.sourceMismatch}, source unknown ${diff.summary.sourceUnknown}, extra ${diff.summary.extra}; actionable ${diff.hasActionableChanges ? 'yes' : 'no'}, blocked ${diff.hasBlockedChanges ? 'yes' : 'no'}\n`,
          );
          for (const entry of diff.entries.filter((item) => item.status !== 'satisfied')) {
            writeOut(`${entry.status.padEnd(16)} ${entry.scope.padEnd(7)} ${entry.skillName}: ${entry.message}\n`);
          }
        }
        return diff.hasDrift ? 2 : 0;
      }
    }
    writeError(`Unknown command.\n\n${help}`);
    return 1;
  } catch (caught) {
    writeError(`${caught instanceof Error ? caught.message : 'Unknown CLI error.'}\n`);
    return 1;
  }
}
