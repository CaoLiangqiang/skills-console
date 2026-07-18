import React, {useMemo, useState} from 'react';
import {Box, Text, useInput} from 'ink';

import {
  applyProfilePlan,
  buildProfileApplyPlan,
  type ProfileApplyPlanItem,
} from '../application/profile-apply.js';
import {diffProfile} from '../application/profile-diff.js';
import {
  exportInventoryProfile,
  saveProfile,
} from '../application/profile-store.js';
import type {ProfileDiff, SkillsProfile} from '../domain/profile.js';
import type {Inventory} from '../domain/types.js';
import {resolveDataRoot} from '../platform/data-paths.js';

interface ProfileWizardProps {
  action: 'export' | 'apply';
  path: string;
  inventory: Inventory;
  profile?: SkillsProfile;
  diff?: ProfileDiff;
  onClose: () => void;
  onInventory: (inventory: Inventory) => void;
  onProfile: (profile: SkillsProfile, diff: ProfileDiff) => void;
}

export function ProfileWizard({
  action,
  path,
  inventory,
  profile,
  diff,
  onClose,
  onInventory,
  onProfile,
}: ProfileWizardProps) {
  const [state, setState] = useState<'confirm' | 'working' | 'done' | 'error'>('confirm');
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState('');
  const applyPlan = useMemo(
    () => (action === 'apply' && diff ? buildProfileApplyPlan(diff, inventory) : []),
    [action, diff, inventory],
  );
  const executable = applyPlan.filter((item) => item.command && item.action !== 'skip');

  const execute = async () => {
    setState('working');
    try {
      if (action === 'export') {
        const exported = exportInventoryProfile(inventory);
        await saveProfile(path, exported);
        const updatedDiff = diffProfile(exported, inventory);
        onProfile(exported, updatedDiff);
        setMessage(`Exported ${exported.skills.length} project Skill declaration(s).`);
        setState('done');
        return;
      }
      if (!profile || !diff) {
        throw new Error('No valid profile is loaded.');
      }
      if (executable.length === 0) {
        setMessage('Profile has no executable changes.');
        setState('done');
        return;
      }
      const result = await applyProfilePlan(applyPlan, inventory, {
        dataRoot: resolveDataRoot(inventory.environment.homeDir),
        onProgress: (item: ProfileApplyPlanItem, index: number, total: number) =>
          setProgress(`${index + 1}/${total} ${item.action} ${item.entry.skillName}`),
      });
      const updatedDiff = diffProfile(profile, result.inventory);
      onInventory(result.inventory);
      onProfile(profile, updatedDiff);
      const finalState = !updatedDiff.hasDrift
        ? 'desired state satisfied'
        : updatedDiff.hasBlockedChanges
          ? 'blocked differences remain'
          : 'actionable differences remain';
      setMessage(
        `Executed ${result.operations.length} operation(s); skipped ${result.skipped.length}; ${finalState}.`,
      );
      setState('done');
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : 'Profile operation failed.');
      setState('error');
    }
  };

  useInput((input, key) => {
    if (state === 'working') {
      return;
    }
    if (state === 'done' || state === 'error') {
      if (key.return || key.escape || input === 'q') {
        onClose();
      }
      return;
    }
    if (key.escape) {
      onClose();
    } else if (input.toLowerCase() === 'y') {
      void execute();
    }
  });

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box borderStyle="round" borderColor="magenta" paddingX={1} flexDirection="column">
        <Text bold color="magenta">
          {action === 'export' ? 'Export project profile' : `Apply ${profile?.name ?? 'profile'}`}
        </Text>
        <Text wrap="truncate-middle"><Text dimColor>Path </Text>{path}</Text>
        {state === 'confirm' && action === 'export' ? (
          <Box flexDirection="column" marginTop={1}>
            <Text>Capture the current mutable project-scope Skills as desired state.</Text>
            <Text color="yellow">User/global and externally managed Skills are excluded.</Text>
            <Text bold>Press y to write profile · esc cancel</Text>
          </Box>
        ) : null}
        {state === 'confirm' && action === 'apply' ? (
          <Box flexDirection="column" marginTop={1}>
            <Text>
              <Text dimColor>Install/reinstall </Text>{executable.filter((item) => item.action === 'install').length}
              <Text dimColor> · remove </Text>{executable.filter((item) => item.action === 'remove').length}
              <Text dimColor> · skip </Text>{applyPlan.filter((item) => item.action === 'skip').length}
            </Text>
            {executable.slice(0, 8).map((item) => (
              <Text key={item.entry.id} wrap="truncate-middle">
                {item.action === 'install' ? '+' : '-'} {item.command?.displayCommand}
              </Text>
            ))}
            {profile?.policy.removeExtras ? (
              <Text color="red">removeExtras is enabled; undeclared Skills may be removed.</Text>
            ) : (
              <Text color="green">removeExtras is disabled; undeclared Skills are preserved.</Text>
            )}
            <Text color="green">Every command creates its own transaction snapshot.</Text>
            <Text bold>Press y to apply · esc cancel</Text>
          </Box>
        ) : null}
        {state === 'working' ? (
          <Box flexDirection="column" marginTop={1}>
            <Text color="yellow">Working…</Text>
            {progress ? <Text>{progress}</Text> : null}
          </Box>
        ) : null}
        {state === 'done' ? (
          <Box flexDirection="column" marginTop={1}>
            <Text color="green">{message}</Text>
            <Text dimColor>enter close</Text>
          </Box>
        ) : null}
        {state === 'error' ? (
          <Box flexDirection="column" marginTop={1}>
            <Text color="red">{message}</Text>
            <Text dimColor>enter close</Text>
          </Box>
        ) : null}
      </Box>
    </Box>
  );
}
