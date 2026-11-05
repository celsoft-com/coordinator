/** A repo's secrets: names and states in the page's state, values only on the Secrets category's own request. */

import { z } from 'zod';
import { Repo } from './repo';
import { Slot } from './track';

/** A secret's name: an environment variable's, so it can never carry `=`, a newline, or a value. */
export const SecretName = z
	.string()
	.max(64, { error: 'A secret name is at most 64 characters.' })
	.regex(/^[A-Z_][A-Z0-9_]*$/, { error: 'A secret name is capitals, digits, and underscores, not starting with a digit, such as STRIPE_KEY.' });

/** A secret's value: one line, so it can never add a second line to the file. */
export const SecretValue = z
	.string()
	.min(1, { error: 'Type a value, then save.' })
	.max(8192, { error: 'A secret is at most 8192 characters.' })
	.regex(/^[^\r\n]*$/, { error: 'A secret is one line. Remove the line break, then save.' });

/** filled: its line has a value; empty: its line has none; missing: secrets.tmpl declares it and the file has no line. */
export const SecretState = z.enum(['filled', 'empty', 'missing']);
export type SecretState = z.infer<typeof SecretState>;

export interface SecretKeyView {
	name: string;
	state: SecretState;
	/** secrets.tmpl names it. */
	declared: boolean;
}

/** A repo's secrets in the page's state: whether its .env.secrets is gitignored, and each name's state, never a value. */
export interface SecretsView {
	ignored: boolean;
	keys: SecretKeyView[];
}

/** Whose .env.secrets: a repo's main checkout, or a slot's worktree. */
export type SecretsTarget = { repo: string } | { slot: string };

const changes = z.record(SecretName, SecretValue).refine((c) => Object.keys(c).length > 0, 'Change at least one secret.').optional();

/** The Secrets category's request, for a repo or a slot: read the values, or save some. */
export const SecretsRequest = z.union([z.strictObject({ repo: Repo, changes }), z.strictObject({ slot: Slot, changes })]);

export const SECRETS_CATEGORY = 'secrets';

const STATE_TEXT: Record<SecretState, string> = {
	filled: 'In .env.secrets.',
	empty: 'In .env.secrets with no value yet.',
	missing: 'Declared in secrets.tmpl, not in .env.secrets yet. Saving adds it.'
};

/** The Secrets category as the kit's Settings reads it: each name a secret setting, saved only with the Save bar. */
export function secretsCategory(view: SecretsView, where: 'repo' | 'worktree' = 'repo') {
	return z
		.object(
			Object.fromEntries(
				view.keys.map((k) => [
					k.name,
					SecretValue.default('').meta({
						title: k.name,
						description: k.declared ? STATE_TEXT[k.state] : `${STATE_TEXT[k.state]} Not declared in secrets.tmpl.`,
						secret: true,
						placeholder: 'Not set'
					})
				])
			)
		)
		.meta({
			title: 'Secrets',
			description: view.ignored
				? `The names in this ${where}'s .env.secrets and secrets.tmpl. A change is written to the file only when you save it, and no agent ever sees a value.`
				: `.env.secrets is not gitignored in this ${where}, so nothing can be saved. Add it to .gitignore first.`,
			icon: 'key-round',
			save: 'button'
		});
}
