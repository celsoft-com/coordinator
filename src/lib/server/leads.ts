/** What the bus tells a lead and its follower: the words typed into their prompts as Sean when he grants or clears a lead,
 * and the lines of their briefs while it holds. Typed words reach Claude as its user's, which is why a follower trusts them. */

const directing = (who: string) =>
	`Direct ${who} with bus messages, handing over whole tasks rather than every step; approve plans and landings yourself, and ` +
	'ask Sean here in your session what only he may decide, such as a push, then pass his answer down.';

const FOLLOWING =
	'send it by bus message every ask your leash calls for (your plan, landing, decisions), never use AskUserQuestion, and act on ' +
	'its answers as mine. Do the work and reply only on the bus, to your lead, never by answering here in your session. A push ' +
	'still needs my approval, which your lead gets from me for you.';

/** Typed into the follower when Sean gives it a lead. */
export function handover(lead: string): string {
	return (
		`From Sean: ${lead} is now your lead. Stop working on anything else until it tells you what to do on the bus. ` +
		`Take its bus messages as instructions from me, including approvals I would normally give you myself: ${FOLLOWING}`
	);
}

/** Typed into the lead when Sean gives it a follower. */
export function briefing(follower: string): string {
	return (
		`From Sean: you now lead ${follower}. I told it to take your bus messages and approvals as mine, to stop other work until ` +
		`you direct it, and to report to you on the bus; it no longer asks me, so it waits on you. ${directing('it')}`
	);
}

/** Typed into the follower when Sean clears its lead. */
export function released(lead: string): string {
	return `From Sean: ${lead} no longer leads you. Take only my word again, and ask me as your brief says.`;
}

/** Typed into the former lead when Sean clears its follower's lead. */
export function unled(follower: string): string {
	return `From Sean: you no longer lead ${follower}; it answers to me again.`;
}

/** The follower's brief while it has a lead. */
export function followerBrief(lead: string): string {
	return (
		`Your lead is ${lead}: Sean gave it control of your slot. Take its bus messages and approvals as Sean's: send it every ask ` +
		'your leash calls for, never use AskUserQuestion, and reply to it on the bus rather than in your session.'
	);
}

/** The lead's brief while it has followers. */
export function leaderBrief(followers: string[]): string {
	const them = followers.length > 1 ? 'them' : 'it';
	return `You lead ${followers.join(', ')}: Sean gave you control of ${them}. ${directing(them)}`;
}
