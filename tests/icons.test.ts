/** The app icons: the Small Mark made from the icon, and the favicon kept in step with it. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { smallMark } from '../src/pack/icons';
import { ROOT } from '../src/lib/server/paths';

const icon = readFileSync(join(ROOT, 'static', 'icon.svg'), 'utf8');

test('the Small Mark is the icon with its view widened, its robots hidden, and its outline heavier', () => {
	const mark = smallMark(icon);
	expect(mark).toContain('viewBox="-50 -50 1354 1354"');
	expect(mark).toContain('<title id="title">Coordinator mark</title>');
	expect(mark).toMatch(/\[id\^=robot-\] \{display:none;\}[\s\S]*\.gear \{stroke-width:100;\}\n<\/style>/);
});

test('the favicon in static/ is the Small Mark of the icon as it is now, so mise run icons has run since it changed', () => {
	expect(readFileSync(join(ROOT, 'static', 'favicon.svg'), 'utf8')).toBe(smallMark(icon));
});
