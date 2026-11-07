/** Claude Code's own record of conversations: one folder per working folder under its config folder's projects/, named for
 * the folder, so a conversation resumes only from the folder it was had in. */

import { existsSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where Claude keeps the conversations had in folder. */
export function transcriptsOf(folder: string, config = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')): string {
	return join(config, 'projects', folder.replace(/[^a-zA-Z0-9]/g, '-'));
}

/** Move the conversations had in one folder to another, so they resume there; false when there are none, or the new
 * folder already has some of its own. */
export function moveTranscripts(from: string, to: string, config?: string): boolean {
	const [source, target] = [transcriptsOf(from, config), transcriptsOf(to, config)];
	if (!existsSync(source) || existsSync(target)) return false;
	renameSync(source, target);
	return true;
}
