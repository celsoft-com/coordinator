/** Message Types: each a name, when to use it, and its body as a zod schema, which is also the schema the catalog shows. */

import { z } from 'zod';
import { Commit, Link, oneLine } from '../schemas/text';
import { Branch, isSlot } from '../schemas/track';
import { RepoSettingsChange } from '../schemas/repoSettings';
import { EditableKind, PartName, WRITING_RULE } from '../schemas/profiles';
import { FollowerRepos, IssueLink } from '../schemas/issue';
import { DocName, docOfPath } from '../schemas/doc';
import { AskKind, IssueAddress, IssueMove, IssueState, IssueTitle, IssueType, invalid, Leash, Refused, Repo, USER, FORMER_USER, Slot, Slug, Track } from './model';
import { GATED, StageName } from './stages';
import { SecretName } from '../schemas/secrets';
import { CommitEmail, CommitName, GitHubName, SshKey } from '../schemas/login';

const text = (description: string) => z.string().min(1).describe(description);

// The user's address was sean before it was user; agents started then still name it so.
const Recipient = z
	.string()
	.transform((value) => (value === FORMER_USER ? USER : value))
	.refine((value) => value === USER || isSlot(value), { error: (i) => `'${String(i.input)}' is not a slot, org/repo@track` });

const repoField = (description: string) => Repo.describe(description);

const issueField = (description = 'the issue, org/repo#slug') => IssueAddress.describe(description);

export const SendBody = z.strictObject({
	to: Recipient.describe('a slot, org/repo@track, or user'),
	text: text('the message'),
	about: issueField('the issue it concerns, org/repo#slug').optional()
});

const existingField = z.boolean().describe(
	"when a follower repo's slot on the track already exists, or a worktree is at its place, make it the follower; left out, such a follower refuses the whole request"
);

export const StartBody = z.strictObject({
	type: text("an Agent Type's name"),
	track: Track.describe(
		'the track it goes down, a valid git branch name (it names its tab and branch); agents in several repos share a track by ' +
			'naming the same one, and slashes group tracks, as in web/login'
	),
	task: text('everything the agent needs to do its work'),
	repo: repoField("the repo to start it in, as org/repo from the catalog's repos; default is your own").optional(),
	profile: PartName.describe("a profile to give it on top of its repo's: its skills are added, and its handlers follow the repo's at each event").optional(),
	leash: Leash.describe('gated (the default): it asks the user before building and before landing; free: it asks neither').optional(),
	keep_open: z.boolean().describe('keep it running after its work lands; default false, so the bus ends it').optional(),
	issue: issueField(
		"an issue of the repo for it to hold: the bus gives it to the new slot before starting, or holding, the agent, refuses " +
			'the start if it cannot, and tells the agent in its task'
	).optional(),
	also: z.array(IssueAddress).describe(
		'other issues of the repo, related to issue, for it to hold and work in the same branch; each is given to the slot with issue, ' +
			'or the start is refused whole; none may name follower repos'
	).optional(),
	existing: existingField.optional()
});

export const AskBody = z.strictObject({
	kind: AskKind.describe('plan: your approach, before building; done: your finished work, before landing; pr: a pr you are about to send; question: a decision'),
	text: oneLine('An ask', 300).describe('what you ask, in one line of at most 300 characters, as the user will see it on their page and console'),
	about: issueField('the issue it concerns, org/repo#slug').optional()
});

export const LeashBody = z.strictObject({
	to: Slot.describe('the slot whose leash changes'),
	leash: Leash.describe('gated or free').optional(),
	keep_open: z.boolean().describe('keep its agent running after its work lands').optional()
});

export const LeadBody = z.strictObject({
	to: Slot.describe('the slot that follows'),
	lead: Slot.describe('the slot that leads it; leave it out to clear its lead').optional()
});

export const FollowerBody = z.strictObject({
	lead: Slot.describe('the slot that leads it: your own, unless you are user'),
	repo: repoField("the follower repo, org/repo: its slot on the lead's track follows the lead"),
	type: text("the Agent Type for a new agent there; default free").optional(),
	task: text('what the follower is for, given to a new agent there; the bus adds that it follows the lead and introduces itself').optional(),
	existing: existingField.optional()
});

export const FollowerAnswerBody = z.strictObject({
	request: z.number().int().min(1).describe("the follower request's id"),
	approve: z.boolean().describe('true runs it as if user sent it; false declines it'),
	note: text('why, told to the lead').optional()
});

export const IssueFollowersBody = z.strictObject({
	issue: IssueAddress.describe('the issue, org/repo#slug'),
	repos: FollowerRepos.describe("the issue's follower repos, org/repo each, replacing the list; empty clears it")
});

export const LandedBody = z.strictObject({
	commit: Commit.describe("the commit the work landed as, on the repo's default branch: its hash, short or full; the bus links it; leave it out when there was nothing to push").optional(),
	note: text('what was done, in a line or two').optional(),
	about: issueField('the issue the work was for, which this closes').optional()
});

export const LandBody = z.strictObject({
	title: oneLine('A title', 200).describe("the work in one line of at most 200 characters: the PR's title, or what the push to the default branch carries"),
	summary: oneLine('A summary', 300).describe("the change in one plain sentence of at most 300 characters, the line the repo's history shows under the title; required unless no_code").optional(),
	built: z.string().trim().min(1).max(4000).describe('what was built, in a few plain lines, as the repo\'s history keeps it for this landing; required unless no_code').optional(),
	challenges: z.string().max(4000).describe('what was hard along the way, in a few plain lines: dead ends, surprises, and above all any change a rebase forced on how something works; empty when nothing was').optional(),
	body: z.string().describe("the PR's description; left out, it is made from summary, built, and challenges").optional(),
	about: issueField('the issue the work is for, which landing closes when end is set').optional(),
	end: z.boolean().describe('this is your last landing: close the issue in about and end you once you rest; leave it out to keep working').optional(),
	also: z.array(IssueAddress).describe('other issues you hold that this work finishes, closed with about when end is set').optional(),
	no_code: z.boolean().describe('your work has nothing to push: the bus checks your branch has no commits to land, pushes nothing, and finishes it as a landing with title as its note').optional()
}).superRefine((b, ctx) => {
	if (b.no_code) return;
	for (const field of ['summary', 'built'] as const)
		if (!b[field]) ctx.addIssue({ code: 'custom', path: [field], message: `${field} is required on a land with code: the repo's history keeps it for this landing` });
});

export const ChangesBody = z.strictObject({
	repo: repoField('the repo, org/repo, one the bus keeps'),
	before: z.number().int().min(1).describe('only those older than this id, for the page after one already read').optional(),
	from: z.string().trim().min(1).max(200).describe('with to, a commit or tag: only the landings whose commits are in from..to, oldest first, all at once').optional(),
	to: z.string().trim().min(1).max(200).describe('with from, a commit, tag, or branch; the default branch on origin when only from is given').optional()
});

export const PushBody = z.strictObject({});

export const PrBody = z.strictObject({
	repo: repoField('the repo the PR is in, org/repo, one the bus keeps; default is your own').optional(),
	head: Branch.describe("the branch the PR is from, a local branch of that repo's clone (any of its worktrees); the bus pushes it first"),
	base: Branch.describe('the branch the PR goes into, on origin'),
	title: oneLine('A title', 200).describe("the PR's title, in one line of at most 200 characters"),
	body: z.string().describe("the PR's description").optional(),
	about: issueField('the issue the work is for; the PR is commented on it, and it is never closed by this').optional()
});

export const PrCloseBody = z.strictObject({
	repo: repoField('the repo the PR is in, org/repo; default is your own').optional(),
	number: z.number().int().min(1).describe("the Work PR's number, as pr answered")
});

export const GITHUB_READS = ['pr'] as const;
export const GitHubBody = z.strictObject({
	what: z.enum(GITHUB_READS).describe("what to read: pr (its state, checks, mergeability, reviews, and comments)"),
	number: z.number().int().min(1).describe("the PR's number in your repo; default is your open PR").optional()
});

export const RepoSettingsBody = z.strictObject({
	repo: repoField('the repo, org/repo'),
	settings: RepoSettingsChange.describe('the settings to change, by name, each checked by its own rule; null clears one back to none chosen')
});

export const StopBody = z.strictObject({ to: Slot.describe('the slot of the agent to stop') });
export const ResumeBody = z.strictObject({ to: Slot.describe('the slot to bring back up') });

export const AdoptBody = z.strictObject({
	type: text('the Agent Type that drives the slot once it is brought up'),
	track: Track.describe('the track: the branch the worktree has checked out'),
	repo: repoField("the repo, as org/repo from the catalog's repos"),
	task: text('what the slot is for, given to its agent when it is brought up'),
	session: z
		.uuid()
		.describe(
			'the Claude session id of a conversation already working in the worktree, to record the slot under it so bringing the ' +
				'slot up resumes that conversation; left out, it comes up as a fresh agent'
		)
		.optional()
});

export const IssueOpenBody = z.strictObject({
	slug: Slug.describe('a short name unique in its repo, such as fix-login'),
	title: IssueTitle.describe('what it is, in one line of at most 120 characters'),
	type: IssueType.describe('bug, feature, task, or chore; default task').optional(),
	description: z.string().default('').describe('the details'),
	repo: repoField('the repo it is for, org/repo; default is your own').optional(),
	holder: Slot.describe('a slot of that repo to hold it at once: your own, to come back to later, or one you work with').optional(),
	blocked_by: z.array(IssueAddress).describe('issues in any repo it waits on: it is blocked until each has landed').optional(),
	links: z.array(IssueLink).describe('links to its work outside the bus, such as its ticket').optional()
});

const IssueBody = z.strictObject({ issue: issueField() });
export const IssueAssignBody = z.strictObject({
	issue: issueField(),
	to: Slot.describe("the slot of the issue's repo to hold it"),
	existing: existingField.optional()
});
export const IssueAskBody = z.strictObject({ issue: issueField(), reason: text('why you need it') });
export const IssueKeepBody = z.strictObject({ issue: issueField(), reason: text('why you are keeping it') });
export const IssueBlockBody = z.strictObject({ issue: issueField(), on: issueField('the issue it waits on, in any repo, org/repo#slug') });
export const IssueUnblockBody = z.strictObject({ issue: issueField(), on: issueField('the issue it should stop waiting on, org/repo#slug') });
export const IssueCommentBody = z.strictObject({ issue: issueField(), text: text('the comment') });
export const IssueLinkBody = z.strictObject({
	issue: issueField(),
	...IssueLink.shape,
	remove: z.boolean().describe('true to take the link with this url away').optional()
});
// A plan's page is an https URL, or a document's link, which is http while the page is served on this Mac alone, or its path.
const PLAN_LINK_RULE = 'A link is an https URL, or a document link from doc_publish.';
const PlanLink = z.string().refine((v) => Link.safeParse(v).success || (/^(https?:\/\/[^/]+)?\//.test(v) && !!docOfPath(v)), { error: PLAN_LINK_RULE });

export const IssuePlanBody = z.strictObject({
	issue: issueField(),
	link: PlanLink.describe("the plan's page: the link doc_publish answered, or an https URL; a new link adds a plan, a known one updates it"),
	name: oneLine('A plan name', 60).describe('what this plan covers, any name that suits the work, such as Phase 2: the page; Plan when left out').optional(),
	approved: z.boolean().describe('true once the user has approved this plan; the bus is the record of approval').optional(),
	replaces: PlanLink.describe("the link of a plan already on the issue that this link takes the place of, keeping its name and approval, such as a plan moved to a document").optional()
});
export const IssuePlanDeleteBody = z.strictObject({
	issue: issueField(),
	link: PlanLink.describe("the link of the plan to delete, as issue_plan recorded it or doc_publish answered it")
});
export const DocPublishBody = z.strictObject({
	issue: issueField('the issue it belongs to, org/repo#slug, of your own repo'),
	name: DocName.describe("its name in the issue, a slug such as store-design; a new name makes a document, a known one replaces its newest version until the issue lands, then adds the next"),
	title: oneLine('A title', 120).describe('its title, as the issue and its page show it'),
	path: text('the page to publish: an HTML file, or a folder with an index.html and the files it loads (plan.json, mockups, images), at most 64MB')
});
export const IssueCloseBody = z.strictObject({ issue: issueField(), note: text('what was done, or why it is closed') });
export const IssuesBody = z.strictObject({
	repo: repoField('only this repo, org/repo').optional(),
	state: IssueState.describe('open (no slot holds it), held (a slot holds it), or closed').optional(),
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
export const BADGE_TONES = ['neutral', 'info', 'success', 'warning', 'danger'] as const;
export const SlotBody = z.strictObject({ slot: Slot.describe('the slot, org/repo@track') });
export const SlotPropertyBody = z.strictObject({
	slot: Slot.describe('the slot, org/repo@track'),
	name: oneLine('A name', 40).describe('its name, shown as its key; setting it again replaces it'),
	value: oneLine('A value', 200).describe('its value; leave it out to clear the property').optional(),
	link: Link.describe('an https URL its value opens').optional()
});
export const SlotBadgeBody = z.strictObject({
	slot: Slot.describe('the slot, org/repo@track'),
	name: oneLine('A name', 40).describe('its key, never shown; setting it again replaces the badge in place'),
	label: oneLine('A label', 40).describe('the words it shows; leave it out to clear the badge').optional(),
	tone: z.enum(BADGE_TONES).default('neutral').describe('its color: neutral, info, success, warning, or danger')
});
export const SlotsBody = z.strictObject({
	track: Track.describe('only slots on this track').optional(),
	repo: repoField('only slots of this repo, org/repo').optional(),
	live: z.boolean().describe('only slots with an agent running').optional()
});
export const ReposBody = z.strictObject({
	repo: repoField('one repo, org/repo: its branches and worktrees, each joined to its slot, agent, and issues').optional(),
	fresh: z.boolean().describe('read git again now, and the default branch, rather than what was read in the last few seconds').optional()
});
export const RepoAddBody = z.strictObject({
	repo: text('org/repo, or any GitHub URL to the repo or a page in it')
});
export const SecretKeyBody = z.strictObject({
	name: SecretName.describe('the secret\'s name, an environment variable\'s: capitals, digits, and underscores, such as STRIPE_KEY'),
	repo: repoField("the repo whose .env.secrets gets it, org/repo; default is your own").optional(),
	slot: z.boolean().describe("true to add it to your own slot's .env.secrets instead, for this track's work only").optional(),
	about: issueField('the issue it is for, org/repo#slug').optional()
});
export const RepoForgetBody = z.strictObject({ repo: repoField('the repo to stop keeping, org/repo') });
const partKind = EditableKind.describe('profile (what agents get, kept in a Repo) or attachment (a folder of skills)');
export const ProfileSaveBody = z.strictObject({
	kind: partKind,
	name: PartName.describe('its name, lowercase words joined by hyphens; a new name creates it'),
	repo: repoField('for a new profile, the kept repo to keep it in, org/repo').optional(),
	seen: z.string().describe("the profile's hash as you read it, so a change over a newer version is refused").optional(),
	change: z.record(z.string(), z.unknown()).describe(
		'the fields to set: for a profile description, skills (per skill group, "all" or a list of its skill names), on_for (org/repo, org/*, or *), ' +
			'handlers (each {name, event, text, every?}), and actions (each {name, label, view: repo, slot, or issue, task, description?}); for an attachment description and path. ' + WRITING_RULE
	)
});
export const ProfileDeleteBody = z.strictObject({ kind: partKind, name: PartName.describe('its name') });
export const ProfilesMoveBody = z.strictObject({ repo: repoField('the kept repo to keep them in, org/repo') });
export const ProfilesBody = z.strictObject({});
export const FoldersBody = z.strictObject({ path: z.string().trim().min(1).describe('a folder under ~, written from ~, such as ~/Development') });
export const LoginSetBody = z.strictObject({
	login: GitHubName.describe('the GitHub login, one gh is signed in as'),
	ssh_key: SshKey.describe('its private SSH key, ~/.ssh/...; none or null to make a new one').optional(),
	name: CommitName.describe('the name its commits carry'),
	email: CommitEmail.describe('the email its commits carry'),
	orgs: z.array(GitHubName).describe("the orgs whose kept repos commit and push as it; an org on another login moves here").optional()
});
export const LoginRemoveBody = z.strictObject({ login: GitHubName.describe('the login to stop keeping') });
export const OrgLoginBody = z.strictObject({
	org: GitHubName.describe('the org'),
	login: GitHubName.describe('a login the bus keeps, for its repos')
});
export const GitHubSignInBody = z.strictObject({
	action: z.enum(['start', 'cancel']).describe("start gh's web sign-in, or cancel it")
});
export const HISTORY_LIMIT = 100;
export const HistoryBody = z.strictObject({
	with: Recipient.describe('only Messages to or from this slot, or user').optional(),
	about: issueField('only Messages about this issue, org/repo#slug').optional(),
	unread: z.boolean().describe('only Messages not yet read').optional(),
	limit: z.number().int().min(1).max(HISTORY_LIMIT).default(20).describe('how many, the latest; default 20')
});
export const StatusBody = z.strictObject({
	stage: StageName.describe('a registered stage, from the catalog or stages; never a gated one'),
	text: oneLine('A status', 160).describe("what you are doing now, in a few words (one line, at most 160 characters): the stage's description on the user's page").optional()
});
export const StagesBody = z.strictObject({});

export const ServerBody = z.strictObject({});
export const StageAddBody = z.strictObject({
	name: StageName.describe('the new stage: lowercase snake_case, one to three words, at most 24 characters, not a Herdr state'),
	usage: text('when to use it, in a sentence, so other agents choose it rightly')
});
export const ThrottleBody = z.strictObject({});
export const StartNowBody = z.strictObject({ held: z.number().int().min(1).describe("the held work's id, as throttle lists it") });
export const PausedBody = z.strictObject({ note: text('where you stopped, if it helps you pick up again').optional() });
export const ReadBody = z.strictObject({});
export const WaitingBody = z.strictObject({});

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
		t('message', 'Send a message to a slot, org/repo@track, or to user. Use it to ask, answer, report, or hand off work; ' +
			'name the issue it concerns in about. A message to a slot with no agent running is held, and the bus brings ' +
			'the slot back up; while resources are short, the throttle brings it up once they recover.', SendBody),
		t('start', "Start an agent of one of the Agent Types in the catalog with a task, on a track, in its own slot in the repo. " +
			'The reply gives its id; it reports back to you by message. Agents in several repos go down one track together by ' +
			'naming the same track, but a repo has one slot on a track. While resources are short, the throttle holds it: the reply ' +
			'says held, and you are told by message once it starts.', StartBody),
		t('stop', "End an agent's Session when its work is done or it is no longer needed.", StopBody),
		t('resume', 'Bring a slot whose agent ended back up, in its own worktree, resuming its conversation where it can.', ResumeBody),
		t('adopt', "Make a worktree that already exists at its slot's place a slot the bus knows, with no agent running, or record " +
			'again a known slot with none running, replacing its latest record. A message or resume later brings it up: with session, ' +
			'resuming that conversation with the bus wired in (a Claude Session still running there is the slot\'s agent at once, ' +
			'without the bus, until you stop it), else a fresh agent. It only records: move a worktree elsewhere into place with git first, and ' +
			'after stop, move a moved conversation\'s file to its new folder\'s name in Claude\'s projects folder before resume.', AdoptBody),
		t('throttle', 'See what the throttle sees and is doing: its level, what it says, the agent it asked to pause, and the work ' +
			'it holds until resources recover, oldest first.', ThrottleBody),
		t('start_now', "The user's alone, as their page's Start now: run one piece of work the throttle holds at once, whatever resources say.",
			StartNowBody),
		t('paused', 'Tell the bus you stopped at a safe point after the throttle asked you to pause, because resources ran out; ' +
			'the bus closes you, and brings you back in this conversation once memory recovers.', PausedBody),
		t('ask', 'Tell the bus you are about to ask the user, then ask them with your AskUserQuestion tool in your own session: your plan ' +
			'before building, your finished work before landing, a pr before you send it, or a decision. The user is told you wait; your next send shows you ' +
			'carried on.', AskBody),
		t('land', "Land your slot's branch, the only way your work reaches the default branch: the bus checks it is committed and " +
			"on the latest origin default branch, then lands the commit it checked as the repo's Landing Method says (pushed to the " +
			'default branch, or pushed as your branch with a PR opened or updated). It closes the issue in about once ' +
			'the work is on the default branch, and ends you once you rest, when end is set; without it you keep working; a refusal says why, and nothing is pushed. ' +
			'With no_code, work with nothing to push finishes the same way. A lead whose followers have not all landed stays up, ' +
			'its issue held, until they have.', LandBody),
		t('push', "Push your slot's own branch to origin under its own name, to back up work, run CI, or share it; it lands nothing.", PushBody),
		t('pr', 'Open a PR that is itself part of your work, such as a preview environment for your branch, or one that bootstraps ' +
			"a system you are deploying: the bus pushes head and opens the PR as the org's account, and records it as " +
			'your Work PR. It is never a landing: it never changes your stage, closes an issue, or ends you, and the bus does not ' +
			'watch it; follow it yourself with gh pr view and gh pr checks. Never use it to land your work: that is land, which is ' +
			'refused while a Work PR from your branch into the default branch is open, so close it first. Sending it again for the same head and base pushes and keeps that PR.', PrBody),
		t('pr_close', 'Close a Work PR you opened with pr, when it has done its job or before you land the work it was opened ' +
			'from; any other PR is refused.', PrCloseBody),
		t('github', 'Read what the bus allows from GitHub for your repo, with the right account: pr, your PR\'s state, checks, ' +
			'mergeability, reviews, and comments. Anything else is refused.', GitHubBody),
		t('landed', 'Report work that needs no land: done with nothing to push (an answer, a review), with a note, or already on ' +
			"the repo's default branch, with the commit it landed as, which the bus links. It closes the issue in about. Work with " +
			'commits to land lands with land, which reports landed itself; landed is refused while your branch has commits to land.', LandedBody),
		t('leash', "The user's alone: set a slot's leash, gated or free, and whether its agent stays open after landing; the slot is told.",
			LeashBody),
		t('lead', "The user's alone: give a slot a lead, another slot whose bus messages and approvals it then takes as the user's, " +
			'or clear its lead by leaving lead out; the bus tells both in their own sessions, as the user.', LeadBody),
		t('follower', "Bring a repo's slot on a lead's track up as the lead's follower: a new agent there with the lead set, told to " +
			'introduce itself to the lead, or with existing, the slot or worktree already there, led. Every rule is checked first, ' +
			'so a refusal changes nothing. From user it runs at once; from a slot, only for its own slot as lead, held as a ' +
			'follower request until the user approves it.', FollowerBody),
		t('follower_answer', "The user's alone: approve or decline a lead's follower request; approving runs it, checked again.", FollowerAnswerBody),
		t('status', "Name the stage your work is in, from the stages below, and say in a few words what you are doing; both show " +
			"on the user's Web Page beside Herdr's state. Send it at each change of work. The bus alone sets the gated stages, as you " +
			'pass their gates, and refuses status once your work has landed.', StatusBody),
		t('server', "What this coordinator is: its version, its folder ($COORDINATOR_ROOT), its development folder, and the user's " +
			'name and their address on the bus. Ask whenever you need one of them; a path under the folder is $COORDINATOR_ROOT/...', ServerBody),
		t('stages', 'List every stage with its usage: the fixed ones, and those agents registered. Check it before adding one.', StagesBody),
		t('stage_add', 'Register a stage, with when to use it, only when none in stages fits your work; every agent can name it after.',
			StageAddBody),
		t('issue_open', 'Open an issue in any repo (your own by default); its slug must be new in that repo. Set holder to give it ' +
			'to a slot of that repo at once: your own, as a note of work to come back to, or one you work with. Set blocked_by to ' +
			'the issues it waits on.', IssueOpenBody),
		t('issue_assign', 'Give an issue to a slot of its repo, while no slot holds it or its holder has no agent running; ' +
			'refused while it is blocked.', IssueAssignBody),
		t('issue_take', 'Hold an issue of your own repo, while no slot holds it or its holder has no agent running; name none ' +
			"to take the first free one in your repo's order. Blocked issues are skipped, and refused when named.", IssueTakeBody),
		t('issue_block', 'Make an issue wait on another, in any repo: it is blocked, never handed out, until that one lands. ' +
			'Refused for itself, an unknown issue, one closed without landing, or one that already waits on it.', IssueBlockBody),
		t('issue_unblock', 'Stop an issue waiting on another; once it waits on nothing unlanded, its holder and user are told it is ready.',
			IssueUnblockBody),
		t('issue_move', "Move an open issue, one no slot holds, to the top of its repo's order, or one place up or down; the " +
			'first is the next taken. Held and closed issues are not ordered.', IssueMoveBody),
		t('issue_ask', 'Ask the slot holding an issue of your own repo, whose agent is running, to hand it to you.', IssueAskBody),
		t('issue_hand_over', 'Hand an issue you hold to the slot that asked for it.', IssueHandOverBody),
		t('issue_keep', 'Keep an issue you hold that a slot asked for, saying why.', IssueKeepBody),
		t('issue_release', "Stop holding an issue, leaving it open, last in its repo's order, for any slot of its repo to take.", IssueReleaseBody),
		t('issue_comment', 'Add a comment to an issue.', IssueCommentBody),
		t('issue_link', "Add a link to an issue's work outside the bus, such as its ticket or a page, shown on its page; once per url. " +
			'With remove, take the link with that url away.', IssueLinkBody),
		t('issue_plan', "Record one of an issue's plans on it as soon as it is published: its page's link, a name for its part of " +
			'the work, and approved once the user approves it; by the issue\'s holder or user. A new link adds a plan, so an issue keeps ' +
			'as many as the work needs, a known link with a name renames that plan, and replaces moves a plan to a new link in place; the bus is the record of approval, and a cleared or new session finds the plans here.', IssuePlanBody),
		t('issue_plan_delete', "Delete one of an issue's plans, by anyone at any time, closed issues included: it only removes the link from the " +
			"issue's plans, and a document it links to stays.", IssuePlanDeleteBody),
		t('doc_publish', "Publish an HTML page as one of an issue's documents, kept for good and served by the coordinator, the better home " +
			"for a plan or any page you show the user than a Claude artifact: the bus copies the file or folder at path in place of the document's " +
			'newest version, or as its next once the issue\'s work has landed since, and answers with its link, the same view on the Web Page and in a tab of its own, under a live header of its ' +
			'issue and slot. Give a plan\'s link to issue_plan. Pages may load /docs/doc.js for that context and to ask to act as the user.', DocPublishBody),
		t('issue_followers', "The user's alone: set an issue's follower repos, kept repos other than its own; when it is started or " +
			"passed to a slot, each one's slot on that track comes up as the holder's follower.", IssueFollowersBody),
		t('issue_close', 'Close an issue, saying what was done; only an explicit close ends an issue.', IssueCloseBody),
		t('issues', "List issues, by repo, state (open, held, or closed), or holding slot: open ones in each repo's order, " +
			'then held and closed ones, newest first.', IssuesBody),
		t('slot', "One slot's whole picture: its agent and stage, its Landing (state, method, commit, PR number and link), the " +
			'issues it holds, and its properties and badges.', SlotBody),
		t('slot_property', "Set one of a slot's properties, a name and value shown on its page, with an optional link its value " +
			'opens; the same name again replaces it, and no value clears it. Kept for the next agent on the slot.', SlotPropertyBody),
		t('slot_badge', "Set one of a slot's badges, a short label in a tone shown beside its stage, by a name that keys it, so " +
			'changing state keeps one badge; no label clears it. Kept for the next agent on the slot.', SlotBadgeBody),
		t('slots', "List the slots the bus knows, each with its agent's Agent Type, state, task, and latest status; by track, " +
			'repo, or only those with an agent running.', SlotsBody),
		t('repos', "List the repos the bus keeps, each with its checkout, default branch, agents running, slots, and open or held issues; " +
			"name one for its local branches and worktrees from git, each branch with the slot on it, its agent's state and " +
			'stage, and the issues it holds, then worktrees outside the layout, which the bus never adopts.', ReposBody),
		t('changes', "Read a repo's Change Summaries, its history of landings: 20 at a time, newest first, each with its title, " +
			'one-line summary, what was built, the challenges, and its PR or commit link; more says older ones remain, read with before.', ChangesBody),
		t('repo_add', 'Keep a repo, named by org/repo or a GitHub URL: the clone already at its place under repos, or cloned ' +
			'there from GitHub first; its default branch is read from git. Agents start only in repos the bus keeps.', RepoAddBody),
		t('secret_key', "When your work needs a new secret, add its empty name with this: " +
			"the bus appends NAME= to the repo's .env.secrets only when no line names it, and tells the user, who fills in the value " +
			"from the repo's Settings. Your slot's worktree starts with a copy of the repo's file, made when your agent starts; with slot, " +
			"the name goes in your slot's own file instead, for a secret only this track needs, gone when the track is cleaned up. " +
			"The reply says added or already there, never anything about a value; you never read, set, or overwrite one.", SecretKeyBody),
		t('repo_settings', "The user's alone: change some of a repo's settings, such as landing (how its agents' work lands: push or pr), pre_land, during_land, and post_land (its Landing Scripts, .mjs files in the repo the server runs before each landing, while its PR is open, and after), during_every (how often During landing runs), order (the order its agents get the Profiles on for it, after base), and defaults (on or off: whether its agents get the built-in defaults Profile).", RepoSettingsBody),
		t('repo_forget', "The user's alone: stop keeping a repo, leaving its files; refused while it has agents running or open or held issues.",
			RepoForgetBody),
		t('login_set', "The user's alone: add or change a GitHub login the bus keeps: its SSH key (made and uploaded when none is named), " +
			"the name and email its commits carry, and its orgs; the bus writes it into every kept repo of those orgs.", LoginSetBody),
		t('login_remove', "The user's alone: stop keeping a GitHub login; its key, gh's sign-in, and repos' config stay.", LoginRemoveBody),
		t('org_login', "The user's alone: point an org's kept repos at a GitHub login the bus keeps.", OrgLoginBody),
		t('github_sign_in', "The user's alone: start gh's web sign-in, which shows a one-time code on the page, or cancel it.", GitHubSignInBody),
		t('profiles', 'List the Profiles (base first, which every agent gets, then defaults, the Default Skills, on unless a repo turns it off), each with the repo it is kept in, ' +
			'the repos it is on for, and its own event handlers and actions; and the skills by source (shipped base and extra, each attached folder, each npx skills source, ' +
			'and each marketplace plugin). A profile chooses from each source all of it or some skills.', ProfilesBody),
		t('profile_save', "The user's alone: create or change a Profile, saved in the repo it is kept in (at once where that repo's git ignores .coord_repo/, " +
			"else landed there the repo's way), or an attached folder (a folder of skills under ~, used In Place, its path in change); base and defaults are never changed.", ProfileSaveBody),
		t('profile_delete', "The user's alone: delete a Profile from its repo, or detach a folder no profile takes from.", ProfileDeleteBody),
		t('profiles_move', "The user's alone: move the Profiles from before they were kept in repos into the kept repo named, as one change landed there.", ProfilesMoveBody),
		t('folders', "The user's alone: the folders inside a folder under ~, for choosing one to attach.", FoldersBody),
		t('history', 'Look over recent Messages, oldest first: to or from a slot (or user), about an issue, or not yet read. ' +
			'It marks nothing read.', HistoryBody),
		t('read', 'Read your unread Messages, and the catalog if it changed. Use it whenever the bus tells you Messages are ' +
			'waiting.', ReadBody),
		t('waiting', "Whether Messages wait for you: the newest unread one's id, or null. The agents' plugin asks it after each " +
			'step to tell you; you need not send it yourself.', WaitingBody)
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
		readonly allowed: readonly string[] | null = null,
		/** Every stage status may name, gated ones marked. */
		readonly stages: { name: string; usage: string }[] = []
	) {}

	render(changed = true): string {
		const lines = [(changed ? 'The bus catalog changed. ' : 'The bus catalog. ') + 'Agent Types you can start with a start message:'];
		lines.push(...(this.agents.length ? this.agents.map((a) => `- ${a.name}: ${a.description}`) : ['- (none)']));
		lines.push('Message Types you can send with the send tool (type, then body fields):');
		for (const kind of Object.values(TYPES).filter((k) => !this.allowed || this.allowed.includes(k.name))) {
			const fields = fieldsOf(kind).map(([name, required]) => name + (required ? '' : '?')).join(', ');
			lines.push(`- ${kind.name} (${fields}): ${kind.description}`);
		}
		if (this.stages.length && (!this.allowed || this.allowed.includes('status'))) {
			lines.push(`Stages, for status (${[...GATED].join(', ')} are set by the bus only):`);
			lines.push(...this.stages.map((st) => `- ${st.name}: ${st.usage}`));
		}
		lines.push('Slots with an agent running now: ' + (this.sessions.join(', ') || 'none') + '.');
		lines.push('Repos an agent can start in: ' + (this.repos.join(', ') || 'none') + '.');
		return lines.join('\n');
	}
}
