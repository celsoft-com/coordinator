/** Build a live mockup of the Web Page into one self-contained HTML file for a plan.
 *  Usage: pnpm exec tsx mockups/build.ts <out.html> [--state <state.json>] [--answers <answers.ts>]
 *  Without --state it uses mockState(); the page builds from this worktree, so its edits are what the mockup shows. */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'vite';
import { mockState } from './state';
import { mockupConfig } from './vite.config';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

const { values, positionals } = parseArgs({ allowPositionals: true, options: { state: { type: 'string' }, answers: { type: 'string' } } });
if (positionals.length !== 1) throw new Error('usage: build.ts <out.html> [--state <state.json>] [--answers <answers.ts>]');

const work = mkdtempSync(join(tmpdir(), 'mockup-'));
let state = values.state && resolve(values.state);
if (!state) writeFileSync((state = join(work, 'state.json')), JSON.stringify(await mockState()));
const answers = values.answers ? resolve(values.answers) : here('answers.ts');

await build(mockupConfig(state, answers, join(work, 'dist')));
execFileSync(here('../harness/skills/plan/scripts/inline'), [join(work, 'dist', 'index.html'), resolve(positionals[0])], { stdio: 'inherit' });
process.exit(0);
