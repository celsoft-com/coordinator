/** Message Types: each a name, when to use it, and its body as a zod schema, which is also the schema the catalog shows. */

import { z } from 'zod';
import { IssueAddress, IssueMove, IssueState, IssueType, invalid, parseSlot, Refused, SEAN, Slot, Slug, Track } from './model';

const text = (description: string) => z.string().min(1).describe(description);

const Recipient = z.string().superRefine((value, ctx) => {
	if (value === SEAN) return;
	try {
		parseSlot(value);
	} catch (e) {
		ctx.addIssue({ code: 'custom', message: (e as Error).message });
	}
});

const issueField = (description = 'the issue, org/repo#slug') => IssueAddress.describe(description);

export const SendBody = z.strictObject({
	to: Recipient.describe('a slot, org/repo@track, or sean'),
	text: text('the message'),
	about: text('the issue it concerns, org/repo#slug').optional()
});

export const StartBody = z.strictObject({
	type: text("an Agent Type's name"),
	track: Track.describe(
		'the track it goes down, a valid git branch name (it names its tab and branch); agents in several repos share a track by ' +
			'naming the same one, and slashes group tracks, as in web/login'
	),
	task: text('everything the agent needs to do its work'),
	repo: text("the repo to start it in, as org/repo from the catalog's repos; default is your own").optional()
});

export const StopBody = z.strictObject({ to: Slot.describe('the slot of the agent to stop') });
export const ResumeBody = z.strictObject({ to: Slot.describe('the slot to bring back up') });

export const AdoptBody = z.strictObject({
	type: text('the Agent Type that drives the slot once it is brought up'),
	track: Track.describe('the track: the branch the worktree has checked out'),
	repo: text("the repo, as org/repo from the catalog's repos"),
	task: text('what the slot is for, given to its agent when it is brought up')
});

export const IssueOpenBody = z.strictObject({
	slug: Slug.describe('a short name unique in its repo, such as fix-login'),
	title: text('what it is, in a line'),
	type: IssueType.describe('bug, feature, task, or chore; default task').optional(),
	description: z.string().default('').describe('the details'),
	repo: text('the repo it is for, org/repo; default is your own').optional(),
	holder: Slot.describe('a slot of that repo to hold it at once: your own, to come back to later, or one you work with').optional()
});

const IssueBody = z.strictObject({ issue: issueField() });
export const IssueAssignBody = z.strictObject({ issue: issueField(), to: Slot.describe("the slot of the issue's repo to hold it") });
export const IssueAskBody = z.strictObject({ issue: issueField(), reason: text('why you need it') });
export const IssueKeepBody = z.strictObject({ issue: issueField(), reason: text('why you are keeping it') });
export const IssueCommentBody = z.strictObject({ issue: issueField(), text: text('the comment') });
export const IssueCloseBody = z.strictObject({ issue: issueField(), note: text('what was done, or why it is closed') });
export const IssuesBody = z.strictObject({
	repo: text('only this repo, org/repo').optional(),
	state: IssueState.optional(),
	holder: Slot.describe('only issues this slot holds').optional()
});
export const IssueTakeBody = z.strictObject({
	issue: issueField("the issue, org/repo#slug; leave it out to take the first free open issue in your repo's order").optional()
});
export const IssueMoveBody = z.strictObject({
	issue: issueField(),
	to: IssueMove.describe("top, up, or down in its repo's order of open issues")
});
export const IssueHandOverBody = IssueBody;
export const IssueReleaseBody = IssueBody;
export const SlotsBody = z.strictObject({
	track: Track.describe('only slots on this track').optional(),
	repo: text('only slots of this repo, org/repo').optional(),
	live: z.boolean().describe('only slots with an agent running').optional()
});
export const HISTORY_LIMIT = 100;
export const HistoryBody = z.strictObject({
	with: Recipient.describe('only Messages to or from this slot, or sean').optional(),
	about: issueField('only Messages about this issue, org/repo#slug').optional(),
	unread: z.boolean().describe('only Messages not yet read').optional(),
	limit: z.number().int().min(1).max(HISTORY_LIMIT).default(20).describe('how many, the latest; default 20')
});
export const StatusBody = z.strictObject({ text: text('the status') });
export const ThrottleBody = z.strictObject({});
export const StartNowBody = z.strictObject({ held: z.number().int().min(1).describe("the held work's id, as throttle lists it") });
export const PausedBody = z.strictObject({ note: text('where you stopped, if it helps you pick up again').optional() });
export const ReadBody = z.strictObject({});

export interface MessageType {
	name: string;
	description: string;
	body: z.ZodObject;
}

export function schemaOf(kind: MessageType): Record<string, unknown> {
	const schema = z.toJSONSchema(kind.body, { io: 'input' }) as Record<string, unknown>;
	delete schema.$schema;
	return schema;
}

/** Each body field and whether it is required. */
export function fieldsOf(kind: MessageType): [string, boolean][] {
	return Object.entries(kind.body.shape).map(([name, field]) => [name, !(field as z.ZodType).safeParse(undefined).success]);
}

export function catalogEntry(kind: MessageType): Record<string, unknown> {
	return { name: kind.name, description: kind.description, body: schemaOf(kind) };
}

const t = (name: string, description: string, body: z.ZodObject): MessageType => ({ name, description, body });

export const TYPES: Record<string, MessageType> = Object.fromEntries(
	[
		t('message', 'Send a message to a slot, org/repo@track, or to sean. Use it to ask, answer, report, or hand off work; ' +
			'name the issue it concerns in about. A message to a slot with no agent running is held, and the bus brings ' +
			'the slot back up; while resources are short, the throttle brings it up once they recover.', SendBody),
		t('start', "Start an agent of one of the Agent Types in the catalog with a task, on a track, in its own slot in the repo. " +
			'The reply gives its id; it reports back to you by message. Agents in several repos go down one track together by ' +
			'naming the same track, but a repo has one slot on a track. While resources are short, the throttle holds it: the reply ' +
			'says held, and you are told by message once it starts.', StartBody),
		t('stop', "End an agent's Session when its work is done or it is no longer needed.", StopBody),
		t('resume', 'Bring a slot whose agent ended back up, in its own worktree, resuming its conversation where it can.', ResumeBody),
		t('adopt', "Make a worktree that already exists at its slot's place a slot the bus knows, with no agent running; " +
			'a message to it later brings it up with a fresh agent there.', AdoptBody),
		t('throttle', 'See what the throttle sees and is doing: its level, what it says, the agent it asked to pause, and the work ' +
			'it holds until resources recover, oldest first.', ThrottleBody),
		t('start_now', "Sean's alone, as his page's Start now: run one piece of work the throttle holds at once, whatever resources say.",
			StartNowBody),
		t('paused', 'Tell the bus you stopped at a safe point after the throttle asked you to pause, because resources ran out; ' +
			'the bus closes you, and brings you back in this conversation once memory recovers.', PausedBody),
		t('status', "Say in a few words what you are doing now; it is shown on Sean's Web Page.", StatusBody),
		t('issue_open', 'Open an issue in any repo (your own by default); its slug must be new in that repo. Set holder to give it ' +
			'to a slot of that repo at once: your own, as a note of work to come back to, or one you work with.', IssueOpenBody),
		t('issue_assign', 'Give an issue to a slot of its repo, while no slot holds it or its holder has no agent running.', IssueAssignBody),
		t('issue_take', 'Hold an issue of your own repo, while no slot holds it or its holder has no agent running; name none ' +
			"to take the first free one in your repo's order.", IssueTakeBody),
		t('issue_move', "Move an open issue to the top of its repo's order, or one place up or down; the first free one is the " +
			'next taken.', IssueMoveBody),
		t('issue_ask', 'Ask the slot holding an issue of your own repo, whose agent is running, to hand it to you.', IssueAskBody),
		t('issue_hand_over', 'Hand an issue you hold to the slot that asked for it.', IssueHandOverBody),
		t('issue_keep', 'Keep an issue you hold that a slot asked for, saying why.', IssueKeepBody),
		t('issue_release', 'Stop holding an issue, leaving it open for any slot of its repo to take.', IssueReleaseBody),
		t('issue_comment', 'Add a comment to an issue.', IssueCommentBody),
		t('issue_close', 'Close an issue, saying what was done; only an explicit close ends an issue.', IssueCloseBody),
		t('issues', "List issues, by repo, state, or holding slot, in each repo's order.", IssuesBody),
		t('slots', "List the slots the bus knows, each with its agent's Agent Type, state, task, and latest status; by track, " +
			'repo, or only those with an agent running.', SlotsBody),
		t('history', 'Look over recent Messages, oldest first: to or from a slot (or sean), about an issue, or not yet read. ' +
			'It marks nothing read.', HistoryBody),
		t('read', 'Read your unread Messages, and the catalog if it changed. Use it whenever the bus tells you Messages are ' +
			'waiting, and between steps of long work.', ReadBody)
	].map((kind) => [kind.name, kind])
);

export interface Parsed {
	type: string;
	body: Record<string, unknown>;
}

/** The body checked against its type's schema, or a refusal saying what is wrong with it. */
export function parse(typeName: unknown, body: unknown): Parsed {
	const kind = typeof typeName === 'string' ? TYPES[typeName] : undefined;
	if (!kind) throw new Refused(`unknown message type '${String(typeName)}'; known: ${Object.keys(TYPES).join(', ')}`);
	const parsed = kind.body.safeParse(body);
	if (!parsed.success) throw invalid(`${kind.name}: `, parsed.error);
	return { type: kind.name, body: parsed.data as Record<string, unknown> };
}

/** What a wired Session can use: Agent Types, Message Types, the slots running now, and the repos to start in. */
export class Catalog {
	constructor(
		readonly agents: { name: string; description: string }[],
		readonly sessions: string[],
		readonly repos: string[],
		/** The Message Types the reader may send; all of them when null. */
		readonly allowed: readonly string[] | null = null
	) {}

	render(changed = true): string {
		const lines = [(changed ? 'The bus catalog changed. ' : 'The bus catalog. ') + 'Agent Types you can start with a start message:'];
		lines.push(...(this.agents.length ? this.agents.map((a) => `- ${a.name}: ${a.description}`) : ['- (none)']));
		lines.push('Message Types you can send with the send tool (type, then body fields):');
		for (const kind of Object.values(TYPES).filter((k) => !this.allowed || this.allowed.includes(k.name))) {
			const fields = fieldsOf(kind).map(([name, required]) => name + (required ? '' : '?')).join(', ');
			lines.push(`- ${kind.name} (${fields}): ${kind.description}`);
		}
		lines.push('Slots with an agent running now: ' + (this.sessions.join(', ') || 'none') + '.');
		lines.push('Repos an agent can start in: ' + (this.repos.join(', ') || 'none') + '.');
		return lines.join('\n');
	}
}
