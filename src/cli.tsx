#!/usr/bin/env node

import React from 'react';
import {render} from 'ink';

import {App} from './ui/App.js';
import {runCliCommand} from './cli-commands.js';

const exitCode = await runCliCommand(process.argv.slice(2));

if (exitCode === undefined) {
  const instance = render(<App />);
  await instance.waitUntilExit();
} else {
  process.exitCode = exitCode;
}
