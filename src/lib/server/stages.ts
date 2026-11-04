/** Stages: which part of its work a slot is in, one mnemonic word beside Herdr's state. Seven are fixed; agents register
 * the rest, each with a usage, in one registry shared by the whole bus. */

import { z } from 'zod';
import { Refused, SessionState } from './model';

export const StageName = z
	.string()
	.max(24)
	.regex(/^[a-z]+(_[a-z]+){0,2}$/, 'a stage is lowercase snake_case, one to three words')
	.refine((name) => !(SessionState.options as readonly string[]).includes(name), "a stage never repeats Herdr's state");

export const StageSchema = z.object({
	name: StageName,
	usage: z.string().min(1),
	/** Who registered it, or null for a fixed one. */
	added_by: z.string().nullable().default(null),
	added_at: z.string().nullable().default(null)
});
export type Stage = z.infer<typeof StageSchema>;

const fixed = (name: string, usage: string): Stage => StageSchema.parse({ name, usage });

export const PLANNING = 'planning';
export const PLAN_REVIEW = 'plan_review';
export const BUILDING = 'building';
export const LAND_REVIEW = 'land_review';
export const LANDING = 'landing';
export const LANDED = 'landed';
export const PR_OPEN = 'pr_open';
export const FOLLOWERS = 'followers';

export const FIXED: Stage[] = [
	fixed(PLANNING, 'Reading the issue and drafting a plan, before any plan is asked about.'),
	fixed(PLAN_REVIEW, 'A plan is in front of the user, or being revised for their comments.'),
	fixed(BUILDING, 'Building and testing an approved plan.'),
	fixed(LAND_REVIEW, 'The work is finished and the user is asked to approve landing it. Set by the bus only.'),
	fixed(LANDING, 'The bus is checking and landing the work, after land. Set by the bus only.'),
	fixed(PR_OPEN, "The work's PR is open, waiting for its merge; the agent rests until something needs it. Set by the bus only."),
	fixed(FOLLOWERS, 'The work landed, and its issue closes once every follower has landed too; the agent waits up for them. Set by the bus only.'),
	fixed(LANDED, 'The work is on the default branch, its issue is closed, and the slot is safe to clean up. Set by the bus only.')
];

/** Stages only the bus sets, at the gates cleanup relies on. */
export const GATED: ReadonlySet<string> = new Set([LAND_REVIEW, LANDING, PR_OPEN, FOLLOWERS, LANDED]);

/** Every stage: the fixed ones first, then those registered, in the order they were added. */
export function allStages(registered: Stage[]): Stage[] {
	return [...FIXED, ...registered];
}

/** The stage an agent names with status, or a refusal saying why it may not. */
export function nameable(registered: Stage[], name: string): string {
	if (GATED.has(name)) throw new Refused(`'${name}' is a gated stage: only the bus sets it, as your work passes its gate`);
	if (!allStages(registered).some((s) => s.name === name))
		throw new Refused(`'${name}' is not a registered stage: list them with stages, and register one with stage_add only when none fits`);
	return name;
}

/** A new stage to register, or a refusal: well-formed, and not one the registry has. */
export function registrable(registered: Stage[], name: string, usage: string, by: string, at: string): Stage {
	if (allStages(registered).some((s) => s.name === name)) throw new Refused(`'${name}' is already a stage; name it with status`);
	const parsed = StageSchema.safeParse({ name, usage, added_by: by, added_at: at });
	if (!parsed.success) throw new Refused(`stage_add: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
	return parsed.data;
}
