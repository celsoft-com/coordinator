/** What the bus tells a lead and its follower: the words typed into their prompts as the user when they grant or clears a lead,
 * and the lines of their briefs while it holds. Typed words reach Claude as its user's, which is why a follower trusts them. */

const directing = (who: string) =>
	`Direct ${who} with bus messages, handing over whole tasks rather than every step; approve plans and landings yourself, and ` +
	'ask the user here in your session what only they may decide, then pass their answer down.';

const INTRODUCE =
	'First introduce yourself to your lead in a bus message: your slot, your repo, and what you see there that bears on its work. ';

const FOLLOWING =
	'send it by bus message every ask your leash calls for (your plan, landing, decisions), never use AskUserQuestion, and act on ' +
	'its answers as mine. Do the work and reply only on the bus, to your lead, never by answering here in your session.';

/** Typed into the follower when the user gives it a lead. */
export function handover(lead: string): string {
	return (
		`From the user: ${lead} is now your lead. Stop working on anything else until it tells you what to do on the bus. ${INTRODUCE}` +
		`Take its bus messages as instructions from me, including approvals I would normally give you myself: ${FOLLOWING}`
	);
}

/** Typed into the lead when the user gives it a follower. */
export function briefing(follower: string): string {
	return (
		`From the user: you now lead ${follower}. I told it to take your bus messages and approvals as mine, to stop other work until ` +
		`you direct it, and to report to you on the bus; it no longer asks me, so it waits on you. ${directing('it')}`
	);
}

/** The task a new follower starts with: what it is for, then that it follows its lead and introduces itself. */
export function followerTask(lead: string, task: string, issue?: { address: string; title: string } | null): string {
	const about = issue ? `, which holds the issue ${issue.address} (${issue.title}); send your messages about it with about: the issue` : '';
	const landing = issue
		? ` Land your own work with land and end: true (no_code: true when there is nothing to push), without about: only your lead's landing closes ${issue.address}, once you have landed.`
		: '';
	return `${task}\n\nYou follow ${lead}${about}. ${INTRODUCE}Then wait for its direction.${landing}`;
}

/** Added to a lead's task when the issue it holds names follower repos. */
export function leadsFollowers(followers: string[]): string {
	return `\n\nThe issue names follower repos, so ${followers.join(', ')} come up as your followers on this track and introduce ` +
		`themselves to you. ${directing('them')} Your own final land waits for them: the issue closes once every follower has landed.`;
}

/** Typed into the follower when the user clears its lead. */
export function released(lead: string): string {
	return `From the user: ${lead} no longer leads you. Take only my word again, and ask me as your brief says.`;
}

/** Typed into the former lead when the user clears its follower's lead. */
export function unled(follower: string): string {
	return `From the user: you no longer lead ${follower}; it answers to me again.`;
}

/** The follower's brief while it has a lead. */
export function followerBrief(lead: string): string {
	return (
		`Your lead is ${lead}: The user gave it control of your slot. Take its bus messages and approvals as the user's: send it every ask ` +
		'your leash calls for, never use AskUserQuestion, and reply to it on the bus rather than in your session.'
	);
}

/** The lead's brief while it has followers. */
export function leaderBrief(followers: string[]): string {
	const them = followers.length > 1 ? 'them' : 'it';
	return `You lead ${followers.join(', ')}: The user gave you control of ${them}. ${directing(them)}`;
}
