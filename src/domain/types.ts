export type Scope = 'user' | 'project';

export type RootKind = 'agent' | 'shared' | 'system' | 'plugin-cache';

export type LinkKind = 'directory' | 'symlink';

export type Severity = 'error' | 'warning' | 'info';

export interface EnvironmentInfo {
  cwd: string;
  projectRoot: string;
  homeDir: string;
  platform: NodeJS.Platform;
  release: string;
  isWsl: boolean;
  nodeVersion: string;
}

export interface SkillRoot {
  id: string;
  path: string;
  scope: Scope;
  kind: RootKind;
  agentIds: string[];
  exists: boolean;
  readable: boolean;
  writable: boolean;
  mutable: boolean;
  maxDepth: number;
  excludedDirectoryNames: string[];
}

export interface AgentHost {
  id: string;
  displayName: string;
  detected: boolean;
  detectionReasons: string[];
  roots: SkillRoot[];
}

export interface Diagnostic {
  id: string;
  code: string;
  severity: Severity;
  message: string;
  path: string | undefined;
  skillName: string | undefined;
}

export interface SkillManifest {
  name: string | undefined;
  description: string | undefined;
  license: string | undefined;
  compatibility: string | undefined;
  allowedTools: string | undefined;
  metadata: Record<string, unknown>;
  source: string | undefined;
  valid: boolean;
  errors: string[];
}

export interface SkillInstallation {
  id: string;
  skillName: string;
  /** Inventory identity; plugin-cache Skills are qualified as plugin-name:skill-name. */
  inventoryName?: string;
  directoryName: string;
  description: string;
  manifestPath: string;
  path: string;
  realPath: string;
  scope: Scope;
  rootKind: RootKind;
  agentIds: string[];
  linkKind: LinkKind;
  mutable: boolean;
  source: string | undefined;
  modifiedAtMs: number;
  isEffective: boolean;
  diagnostics: Diagnostic[];
}

export interface SkillGroup {
  name: string;
  description: string;
  installations: SkillInstallation[];
  agentIds: string[];
  scopes: Scope[];
  errorCount: number;
  warningCount: number;
}

export interface InventoryStats {
  skillCount: number;
  installationCount: number;
  detectedAgentCount: number;
  scannedRootCount: number;
  errorCount: number;
  warningCount: number;
}

export interface Inventory {
  environment: EnvironmentInfo;
  agents: AgentHost[];
  roots: SkillRoot[];
  installations: SkillInstallation[];
  skills: SkillGroup[];
  diagnostics: Diagnostic[];
  stats: InventoryStats;
  scannedAt: string;
}
