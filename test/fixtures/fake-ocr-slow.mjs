#!/usr/bin/env node
// Never answers in time: a stand-in for a reader that hangs.
import { setTimeout } from 'node:timers';
setTimeout(() => {}, 60_000);
