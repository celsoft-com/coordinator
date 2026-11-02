/** Message Types: each a name, when to use it, and its body as a zod schema, which is also the schema the catalog shows. */

import { z } from 'zod';
import { Address, IssueAddress, IssueMove, IssueState, invalid, Key, parseAddress, Refused, SEAN, Slug } from './model';

const text = (description: string) => z.string().min(1).describe(description);

const Recipient = z.string().superRefine((value, ctx) => {
	if (value === SEAN) return;
	try {
		parseAddress(value);
	} catch (e) {
		ctx.addIssue({ code: 'custom', message: (e as Error).message });
	}
});

const issueField = (description = 'the issue, org/repo#slug') => IssueAddress.describe(description);

export const SendBody = z.strictObject({
	to: Recipient.describe('a lane address, org/repo@lane, or sean'),
	text: text('the message'),
	about: text('the issue it concerns, org/repo#slug').optional()
});

export const StartBody = z.strictObject({
	type: text("an Agent Type's name"),
	key: Key.describe(
		'a short label for it, a valid git branch name (it names its tab and branch); slashes group keys, as in web/login'
	),
	task: text('everything the agent needs to do its work'),
	repo: text("the repo to start it in, as org/repo from the catalog's repos; default is your own").optional()
});

export const StopBody = z.strictObject({ to: Address.describe('the lane address of the agent to stop') });
export const ResumeBody = z.strictObject({ to: Address.describe('the lane address to bring back up') });

export const AdoptBody = z.strictObject({
	type: text('the Agent Type that works the lane once it is brought up'),
	key: Key.describe('the lane: the branch the worktree has checked out'),
	repo: text("the repo, as org/repo from the catalog's repos"),
	task: text('what the lane is for, given to its agent when it is brought up')
});

export const IssueOpenBody = z.strictObject({
	slug: Slug.describe('a short name unique in its repo, such as fix-login'),
	title: text('what it is, in a line'),
	description: z.string().default('').describe('the details'),
	repo: text('the repo it is for, org/repo; default is your own').optional(),
	holder: Address.describe('a lane of that repo to hold it at once: your own, to come back to later, or one you work with').optional()
});

const IssueBody = z.strictObject({ issue: issueField() });
export const IssueAssignBody = z.strictObject({ issue: issueField(), to: Address.describe("the lane of the issue's repo to hold it") });
export const IssueAskBody = z.strictObject({ issue: issueField(), reason: text('why you need it') });
export const IssueKeepBody = z.strictObject({ issue: issueField(), reason: text('why you are keeping it') });
export const IssueCommentBody = z.strictObject({ issue: issueField(), text: text('the comment') });
export const IssueCloseBody = z.strictObject({ issue: issueField(), note: text('what was done, or why it is closed') });
export const IssuesBody = z.strictObject({
	repo: text('only this repo, org/repo').optional(),
	state: IssueState.optional(),
	holder: Address.describe('only issues this lane address holds').optional()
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
export const StatusBody = z.strictObject({ text: text('the status') });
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
		t('message', 'Send a message to a lane, by its lane address, or to sean. Use it to ask, answer, report, or hand off work; ' +
			'name the issue it concerns in about. A message to a lane with no agent running is held, and the bus brings ' +
			'the lane back up.', SendBody),
		t('start', 'Start an agent of one of the Agent Types in the catalog with a task and a short key. The reply gives ' +
			'its id; it reports back to you by message. A key may repeat, but not twice in one repo.', StartBody),
		t('stop', "End an agent's Session when its work is done or it is no longer needed.", StopBody),
		t('resume', 'Bring a lane whose agent ended back up, in its own worktree, resuming its conversation where it can.', ResumeBody),
		t('adopt', "Make a worktree that already exists at its lane's place a lane the bus knows, with no agent running; " +
			'a message to it later brings it up with a fresh agent there.', AdoptBody),
		t('status', "Say in a few words what you are doing now; it is shown on Sean's Web Page.", StatusBody),
		t('issue_open', 'Open an issue in any repo (your own by default); its slug must be new in that repo. Set holder to give it ' +
			'to a lane of that repo at once: your own, as a note of work to come back to, or one you work with.', IssueOpenBody),
		t('issue_assign', 'Give an issue to a lane of its repo, while no lane holds it or its holder has no agent running.', IssueAssignBody),
		t('issue_take', 'Hold an issue of your own repo, while no lane holds it or its holder has no agent running; name none ' +
			"to take the first free one in your repo's order.", IssueTakeBody),
		t('issue_move', "Move an open issue to the top of its repo's order, or one place up or down; the first free one is the " +
			'next taken.', IssueMoveBody),
		t('issue_ask', 'Ask the lane holding an issue of your own repo, whose agent is running, to hand it to you.', IssueAskBody),
		t('issue_hand_over', 'Hand an issue you hold to the lane that asked for it.', IssueHandOverBody),
		t('issue_keep', 'Keep an issue you hold that a lane asked for, saying why.', IssueKeepBody),
		t('issue_release', 'Stop holding an issue, leaving it open for any lane of its repo to take.', IssueReleaseBody),
		t('issue_comment', 'Add a comment to an issue.', IssueCommentBody),
		t('issue_close', 'Close an issue, saying what was done; only an explicit close ends an issue.', IssueCloseBody),
		t('issues', "List issues, by repo, state, or holding lane, in each repo's order.", IssuesBody),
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

/** What a wired Session can use: Agent Types, Message Types, the lanes running now, and the repos to start in. */
export class Catalog {
	constructor(
		readonly agents: { name: string; description: string }[],
		readonly sessions: string[],
		readonly repos: string[]
	) {}

	render(changed = true): string {
		const lines = [(changed ? 'The bus catalog changed. ' : 'The bus catalog. ') + 'Agent Types you can start with a start message:'];
		lines.push(...(this.agents.length ? this.agents.map((a) => `- ${a.name}: ${a.description}`) : ['- (none)']));
		lines.push('Message Types you can send with the send tool (type, then body fields):');
		for (const kind of Object.values(TYPES)) {
			const fields = fieldsOf(kind).map(([name, required]) => name + (required ? '' : '?')).join(', ');
			lines.push(`- ${kind.name} (${fields}): ${kind.description}`);
		}
		lines.push('Lanes with an agent running now: ' + (this.sessions.join(', ') || 'none') + '.');
		lines.push('Repos an agent can start in: ' + (this.repos.join(', ') || 'none') + '.');
		return lines.join('\n');
	}
}
