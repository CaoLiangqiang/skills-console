import type {Scope, SkillInstallation} from './types.js';

export interface ProfilePolicy {
  removeExtras: boolean;
  manageUserScope: boolean;
}

export interface ProfileSkill {
  name: string;
  source?: string;
  agentIds: string[];
  scope: Scope;
  mode: 'symlink' | 'copy';
}

export interface SkillsProfile {
  schemaVersion: 1;
  name: string;
  description?: string;
  policy: ProfilePolicy;
  skills: ProfileSkill[];
}

export type ProfileDiffStatus =
  | 'satisfied'
  | 'missing'
  | 'source-mismatch'
  | 'source-unknown'
  | 'extra';

export interface ProfileDiffEntry {
  id: string;
  status: ProfileDiffStatus;
  skillName: string;
  scope: Scope;
  expected?: ProfileSkill;
  actual: SkillInstallation[];
  missingAgentIds: string[];
  message: string;
}

export interface ProfileDiffSummary {
  satisfied: number;
  missing: number;
  sourceMismatch: number;
  sourceUnknown: number;
  extra: number;
}

export interface ProfileDiff {
  profile: SkillsProfile;
  entries: ProfileDiffEntry[];
  summary: ProfileDiffSummary;
  hasChanges: boolean;
}
