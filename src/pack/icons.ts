/** mise run icons: every app icon the page serves, rendered from static/icon.svg, the one source, in headless Chrome.
 * The Small Mark is the same SVG with one style rule added, for sizes where the robots would blur together. Nothing here
 * ships but the files it writes into static/. */

import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import pngToIco from 'png-to-ico';
import { launch } from '../../tests/browser';
import { sweepCrashDumps } from '../../tests/crashDumps';
import { ROOT } from '../lib/server/paths';

const STATIC = join(ROOT, 'static');
/** Service Dark's darkest background, behind the icons a platform shows on a tile of their own. */
export const TILE = '#0a0c0f';

/** The Small Mark: robots hidden, the orbit and spokes thicker, and the gear's outline heavier, its view widened to fit. */
export function smallMark(icon: string): string {
	return icon
		.replace('viewBox="-16 -16 1286 1286"', 'viewBox="-50 -50 1354 1354"')
		.replace('<title id="title">Coordinator app icon</title>', '<title id="title">Coordinator mark</title>')
		.replace('</style>', '[id^=robot-] {display:none;}\n.connections {stroke-width:110;}\n.spokes {stroke-width:90;}\n.gear {stroke-width:100;}\n</style>');
}

/** Each rendered icon: its size, the share of it the icon fills, and its tile's corner radius, if it sits on one. */
const RENDERS: { file: string; size: number; fill: number; radius?: number }[] = [
	{ file: 'apple-touch-icon.png', size: 180, fill: 0.84, radius: 0 },
	{ file: 'icon-192.png', size: 192, fill: 0.84, radius: 0.225 },
	{ file: 'icon-512.png', size: 512, fill: 0.84, radius: 0.225 },
	{ file: 'icon-maskable-512.png', size: 512, fill: 0.7, radius: 0 }
];

const dataUri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

function html(svg: string, size: number, fill: number, radius?: number): string {
	const tile = radius === undefined ? 'transparent' : TILE;
	const corner = radius === undefined ? 0 : radius * size;
	const inner = Math.round(size * fill);
	return `<body style="margin:0;background:transparent"><div style="width:${size}px;height:${size}px;display:grid;place-items:center;background:${tile};border-radius:${corner}px"><img src="${dataUri(svg)}" width="${inner}" height="${inner}"></div></body>`;
}

async function main() {
	const since = Date.now();
	const icon = readFileSync(join(STATIC, 'icon.svg'), 'utf8');
	const mark = smallMark(icon);
	writeFileSync(join(STATIC, 'favicon.svg'), mark);
	const browser = await chromium.launch(launch);
	try {
		const page = await browser.newPage();
		const shot = async (svg: string, size: number, fill: number, radius?: number) => {
			await page.setViewportSize({ width: size, height: size });
			await page.setContent(html(svg, size, fill, radius));
			await page.locator('img').evaluate((img: HTMLImageElement) => img.decode());
			return page.screenshot({ omitBackground: true });
		};
		for (const { file, size, fill, radius } of RENDERS) writeFileSync(join(STATIC, file), await shot(icon, size, fill, radius));
		const ico = await Promise.all([16, 32, 48].map((size) => shot(mark, size, 1)));
		writeFileSync(join(STATIC, 'favicon.ico'), await pngToIco(ico));
	} finally {
		await browser.close();
		sweepCrashDumps(since);
	}
	console.log(`icons written to ${STATIC}`);
}

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) await main();
