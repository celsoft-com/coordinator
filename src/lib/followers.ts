/** What a follower repo gets on a lead's track, worked out the same way by the page's preview and the bus's check. */

import { splitAt } from './schemas/repo';

/** new: no slot there, so an agent starts; existing: a slot is there, taken over only when asked; worktree: a worktree is
 * at its place that the bus does not know (only the bus sees it), adopted only when asked; follows: it already follows this
 * lead; led: another slot leads it; loop: it leads the lead at some depth; own: the lead's own repo. */
export type FateKind = 'new' | 'existing' | 'worktree' | 'follows' | 'led' | 'loop' | 'own';
export interface Fate {
	repo: string;
	slot: string;
	kind: FateKind;
	/** The slot that leads it now, for led. */
	lead: string | null;
}

/** The lead of a slot the bus knows (null when none), or undefined for a slot it does not know. */
export type LeadOf = (slot: string) => string | null | undefined;

export function followerFate(repo: string, lead: string, leadOf: LeadOf): Fate {
	const [leadRepo, track] = splitAt(lead, '@');
	const slot = `${repo}@${track}`;
	const fate = (kind: FateKind, by: string | null = null): Fate => ({ repo, slot, kind, lead: by });
	if (repo === leadRepo) return fate('own');
	const there = leadOf(slot);
	if (there === undefined) return fate('new');
	if (there === lead) return fate('follows');
	if (there) return fate('led', there);
	const seen = new Set<string>();
	for (let at: string | null | undefined = lead; at && !seen.has(at); at = leadOf(at)) {
		if (at === slot) return fate('loop');
		seen.add(at);
	}
	return fate('existing');
}

/** A fate in words, as the page shows it and the bus refuses with it. */
export function fateText(f: Fate, lead: string): string {
	switch (f.kind) {
		case 'new': return `A new agent starts at ${f.slot}, led by ${lead}.`;
		case 'existing': return `${f.slot} already exists; it becomes ${lead}'s follower only if you make existing slots followers.`;
		case 'worktree': return `A worktree is already at ${f.slot}'s place; it is adopted as ${lead}'s follower only if you make existing slots followers.`;
		case 'follows': return `${f.slot} already follows ${lead}.`;
		case 'led': return `${f.slot} is led by ${f.lead}; clear or change its lead first.`;
		case 'loop': return `${f.slot} already leads ${lead}, so it cannot follow it.`;
		case 'own': return `${f.repo} is ${lead}'s own repo; a follower is another repo on its track.`;
	}
}

/** Whether a fate can go ahead: always for new and follows, for existing only when taking existing slots over. */
export const fateOk = (f: Fate, existing: boolean): boolean => f.kind === 'new' || f.kind === 'follows' || ((f.kind === 'existing' || f.kind === 'worktree') && existing);
