/** How the page shows a Field Schema's verdict: the first thing wrong with a value, in the schema's own words. */

import type { z } from 'zod';

/** The first error a schema finds in the value, or '' when it passes. */
export function fieldError(schema: z.ZodType, value: unknown): string {
	const parsed = schema.safeParse(value);
	return parsed.success ? '' : (parsed.error.issues[0]?.message ?? 'Not valid.');
}
