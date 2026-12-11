#!/usr/bin/env node
// Fails the way a reader does on a file it cannot open.
import console from 'node:console';
import process from 'node:process';
console.error('Error: cannot open image');
process.exit(1);
