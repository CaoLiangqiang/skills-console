import React, {useEffect, useState} from 'react';
import {Box, Text, useInput} from 'ink';

import {
  buildDoctorFixPlan,
  executeDoctorFix,
  type DoctorFixPlan,
} from '../application/doctor-fixes.js';
import type {OperationRecord} from '../domain/operations.js';
import type {Diagnostic, Inventory} from '../domain/types.js';
import {resolveDataRoot} from '../platform/data-paths.js';

interface DoctorFixWizardProps {
  diagnostic: Diagnostic;
  inventory: Inventory;
  onClose: () => void;
  onInventory: (inventory: Inventory) => void;
  onRecord: (record: OperationRecord) => void;
}

export function DoctorFixWizard({
  diagnostic,
  inventory,
  onClose,
  onInventory,
  onRecord,
}: DoctorFixWizardProps) {
  const [state, setState] = useState<'loading' | 'confirm' | 'fixing' | 'done' | 'unsupported' | 'error'>('loading');
  const [plan, setPlan] = useState<DoctorFixPlan>();
  const [message, setMessage] = useState('');

  useEffect(() => {
    void buildDoctorFixPlan(diagnostic, inventory).then((resolved) => {
      if (resolved) {
        setPlan(resolved);
        setState('confirm');
      } else {
        setMessage('No deterministic, reversible automatic fix is available for this diagnostic.');
        setState('unsupported');
      }
    });
  }, [diagnostic, inventory]);

  const execute = async () => {
    if (!plan) {
      return;
    }
    setState('fixing');
    try {
      const result = await executeDoctorFix(
        plan,
        inventory,
        resolveDataRoot(inventory.environment.homeDir),
      );
      onInventory(result.inventory);
      onRecord(result.record);
      setMessage(result.message);
      setState('done');
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : 'Doctor repair failed.');
      setState('error');
    }
  };

  useInput((input, key) => {
    if (state === 'loading' || state === 'fixing') {
      return;
    }
    if (state === 'confirm') {
      if (key.escape) {
        onClose();
      } else if (input.toLowerCase() === 'y') {
        void execute();
      }
      return;
    }
    if (key.return || key.escape || input === 'q') {
      onClose();
    }
  });

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box borderStyle="round" borderColor="yellow" paddingX={1} flexDirection="column">
        <Text bold color="yellow">Doctor repair</Text>
        <Text>{diagnostic.message}</Text>
        {state === 'loading' ? <Text color="yellow">Checking repair safety…</Text> : null}
        {state === 'confirm' && plan ? (
          <Box flexDirection="column" marginTop={1}>
            <Text>{plan.description}</Text>
            <Text wrap="wrap"><Text dimColor>From </Text>{plan.sourcePath}</Text>
            <Text wrap="wrap"><Text dimColor>To   </Text>{plan.targetPath}</Text>
            <Text color="green">A snapshot will be created first.</Text>
            <Text bold>Press y to repair · esc cancel</Text>
          </Box>
        ) : null}
        {state === 'fixing' ? <Text color="yellow">Creating snapshot, repairing, and verifying…</Text> : null}
        {state === 'done' ? <Text color="green">{message}</Text> : null}
        {state === 'unsupported' ? <Text dimColor>{message}</Text> : null}
        {state === 'error' ? <Text color="red">{message}</Text> : null}
        {['done', 'unsupported', 'error'].includes(state) ? <Text dimColor>enter close</Text> : null}
      </Box>
    </Box>
  );
}
