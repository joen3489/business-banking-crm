#!/usr/bin/env node
// Prints far more than the output limit allows: a stand-in for a reader gone wrong.
import process from 'node:process';
process.stdout.write('x'.repeat(400 * 1024));
