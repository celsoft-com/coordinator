/** An Anchored Path: a stored path named from one of the places it lives under, never absolute, so a coordinator folder,
 * its development folder, or the whole machine can move and every stored path still finds its place. */

import { z } from 'zod';

/** The coordinator folder the server runs from. */
export const ROOT_VAR = '$COORDINATOR_ROOT';
/** The development folder its agents work in. */
export const DEVELOPMENT_VAR = '$DEVELOPMENT';
/** The user's home folder. */
export const HOME_VAR = '~';

const ANCHORED = /^(\$COORDINATOR_ROOT|\$DEVELOPMENT|~)(\/.*)?$/;

export const AnchoredPath = z
	.string()
	.regex(ANCHORED, `A path under ${ROOT_VAR}, ${DEVELOPMENT_VAR}, or ~, never an absolute one.`);
