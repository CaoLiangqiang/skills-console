import React, {useState} from 'react';
import {Box, Text, useInput} from 'ink';

import {restoreHistoryOperation} from '../application/restore-operation.js';
import type {OperationRecord} from '../domain/operations.js';
import type {Inventory} from '../domain/types.js';
import {resolveDataRoot} from '../platform/data-paths.js';

interface RestoreWizardProps {
  record: OperationRecord;
  inventory: Inventory;
  onClose: () => void;
  onInventory: (inventory: Inventory) => void;
  onRestored: (record: OperationRecord) => void;
}

export function RestoreWizard({
  record,
  inventory,
  onClose,
  onInventory,
  onRestored,
}: RestoreWizardProps) {
  const [state, setState] = useState<'confirm' | 'restoring' | 'done' | 'error'>('confirm');
  const [message, setMessage] = useState('');

  const restore = async () => {
    setState('restoring');
    try {
      const result = await restoreHistoryOperation(
        record,
        inventory.environment,
        resolveDataRoot(inventory.environment.homeDir),
      );
      onInventory(result.inventory);
      onRestored(result.record);
      setMessage(
        `Restored ${result.restore.restoredEntries} backup(s); removed ${result.restore.removedCreatedPaths} newly created path(s).`,
      );
      setState('done');
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : 'Restore failed.');
      setState('error');
    }
  };

  useInput((input, key) => {
    if (state === 'restoring') {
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
      void restore();
    }
  });

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box borderStyle="round" borderColor="yellow" paddingX={1} flexDirection="column">
        <Text bold color="yellow">
          Restore {record.kind} operation
        </Text>
        <Text>
          <Text dimColor>Skills   </Text>
          {record.skillNames.join(', ')}
        </Text>
        <Text>
          <Text dimColor>Scope    </Text>
          {record.scope ?? 'mixed'}
        </Text>
        <Text>
          <Text dimColor>Snapshot </Text>
          {record.snapshotId}
        </Text>
        {state === 'confirm' ? (
          <Box flexDirection="column" marginTop={1}>
            <Text>
              This removes paths created by the operation and restores files captured before it.
            </Text>
            <Text bold color="green">
              Press y to restore · esc cancel
            </Text>
          </Box>
        ) : null}
        {state === 'restoring' ? <Text color="yellow">Restoring and rescanning…</Text> : null}
        {state === 'done' ? (
          <Box flexDirection="column">
            <Text color="green">{message}</Text>
            <Text dimColor>enter close</Text>
          </Box>
        ) : null}
        {state === 'error' ? (
          <Box flexDirection="column">
            <Text color="red">{message}</Text>
            <Text dimColor>enter close</Text>
          </Box>
        ) : null}
      </Box>
    </Box>
  );
}
