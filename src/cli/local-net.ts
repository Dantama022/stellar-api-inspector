#!/usr/bin/env node
/**
 * Standalone entry point for the local-net commands (ISSUE-397). It loads only
 * what integration testing needs, so it starts faster than the full CLI.
 */

import { Command } from 'commander';
import dotenv from 'dotenv';
import { registerLocalNetCommands } from './commands/local-net';

dotenv.config();

const program = new Command().name('stellar-api-inspector');
registerLocalNetCommands(program);
void program.parseAsync(['node', 'stellar-api-inspector', 'local-net', ...process.argv.slice(2)]);
