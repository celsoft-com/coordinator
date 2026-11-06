/** The start prompt is built from the Instruction Kinds in a fixed order: the Agent Type's Type Prompt, the Brief, the
 * Profile Instructions, then the catalog. Each case is held to a snapshot, so moving or naming its parts never changes a word. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import * as agentTypes from '../src/lib/server/agentTypes';
import { prepare, type Request } from '../src/lib/server/launch';
import { USER } from '../src/lib/server/model';
import { tmpPath } from './helpers';

const info = { version: '1.2.3', root: '/coord', development: '/dev', user: { name: 'Ada', address: USER } };
const base: Request = {
	id: 'session-1', track: 't', token: 'tok', busUrl: 'http://x', state: '', task: 'Do it', parent: USER, catalog: 'The catalog.',
	repo: 'acme/api', worktree: '/dev/worktrees/t/acme/api', info
};

const prompt = (req: Partial<Request>, type = 'free') =>
	readFileSync(join(prepare(agentTypes.load()[type], { ...base, state: tmpPath(), ...req }).folder, 'prompt.md'), 'utf8');

test.each([
	['gated, started by the user', {}],
	['free and kept open, started by a slot', { leash: 'free', keepOpen: true, parent: 'acme/web@t' }],
	['a follower with a lead', { lead: 'acme/web@t' }],
	['a lead of followers', { followers: ['acme/web@t', 'acme/db@t'] }],
	["with its profile's start handlers", { started: ['Read the README.', 'Run the tests first.'] }],
	['outside a slot', { repo: null, worktree: null, parent: null }]
] as [string, Partial<Request>][])('the start prompt of an agent %s', (_, req) => {
	expect(prompt(req)).toMatchSnapshot();
});

test("the console's start prompt", () => {
	expect(prompt({ repo: null, worktree: null, parent: null }, 'console')).toMatchSnapshot();
});
