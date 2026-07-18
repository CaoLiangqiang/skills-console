import {createHash} from 'node:crypto';

import type {Inventory} from '../domain/types.js';

export function mutationPlanningInventorySignature(inventory: Inventory): string {
  const roots = inventory.roots
    .map((root) => ({
      path: root.path,
      scope: root.scope,
      kind: root.kind,
      agentIds: [...root.agentIds].sort(),
      exists: root.exists,
      writable: root.writable,
      mutable: root.mutable,
    }))
    .sort((left, right) => left.path.localeCompare(right.path));
  const installations = inventory.installations
    .map((installation) => ({
      skillName: installation.skillName,
      path: installation.path,
      realPath: installation.realPath,
      manifestPath: installation.manifestPath,
      scope: installation.scope,
      rootKind: installation.rootKind,
      agentIds: [...installation.agentIds].sort(),
      linkKind: installation.linkKind,
      mutable: installation.mutable,
      source: installation.source,
      modifiedAtMs: installation.modifiedAtMs,
      isEffective: installation.isEffective,
      diagnosticCodes: installation.diagnostics.map((item) => item.code).sort(),
    }))
    .sort((left, right) => left.path.localeCompare(right.path));
  return createHash('sha256')
    .update(JSON.stringify({roots, installations}))
    .digest('hex');
}
