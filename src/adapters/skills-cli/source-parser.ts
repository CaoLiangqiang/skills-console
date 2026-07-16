import type {SourceSkill} from './types.js';

const ANSI_PATTERN = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d\/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;
const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function stripAnsi(value: string): string {
  return value.replace(ANSI_PATTERN, '');
}

export function parseSourceSkills(output: string): SourceSkill[] {
  const lines = stripAnsi(output).split(/\r?\n/);
  const start = lines.findIndex((line) => line.includes('Available Skills'));
  if (start < 0) {
    return [];
  }

  const skills: SourceSkill[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line.includes('Use --skill')) {
      break;
    }
    const match = /^│\s{4}([a-z0-9][a-z0-9-]{0,63})\s*$/.exec(line);
    if (!match?.[1] || !SKILL_NAME_PATTERN.test(match[1])) {
      continue;
    }

    let description = '';
    for (let descriptionIndex = index + 1; descriptionIndex < lines.length; descriptionIndex += 1) {
      const candidate = lines[descriptionIndex] ?? '';
      if (/^│\s{4}[a-z0-9]/.test(candidate) || candidate.includes('Use --skill')) {
        break;
      }
      const descriptionMatch = /^│\s{6}(.+?)\s*$/.exec(candidate);
      if (descriptionMatch?.[1]) {
        description = descriptionMatch[1];
        break;
      }
    }

    skills.push({name: match[1], description});
  }

  return [...new Map(skills.map((skill) => [skill.name, skill])).values()];
}
