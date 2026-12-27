// Recorded walkthrough of repeating events in the admin event form. Drives a running
// dev server as a synthetic admin, records a video (with on-screen captions) and
// screenshots each step to infra/e2e/.walkthrough/recurring/. Turn the frames into a
// GIF with scripts/frames-to-gif.py.
//
//   pnpm --filter @watts/web dev                                       # in another terminal
//   pnpm --filter @watts/e2e walkthrough:recurring                     # BASE_URL defaults to https://localhost:3050
//   python infra/e2e/scripts/frames-to-gif.py infra/e2e/.walkthrough/recurring
//
// Needs migration 0020 and a LOCAL database (refuses anything else); the seeded
// "Technical Workshop" category is used. Removes its account and events before and after.

import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from '@playwright/test';
import pg from 'pg';
import { loadRootEnv } from '@watts/config/load-env';

loadRootEnv();

const BASE_URL = process.env.BASE_URL ?? 'https://localhost:3050';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', '.walkthrough', 'recurring');
const TITLE = 'Robotics project build session';
const EMAIL = 'walkthrough-admin@watts.local';

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl || !['localhost', '127.0.0.1', '::1', 'postgres'].includes(new URL(dbUrl).hostname)) {
	console.error('Refusing to run: DATABASE_URL must point at a local database.');
	process.exit(1);
}
const db = new pg.Pool({ connectionString: dbUrl });

async function cleanup() {
	await db.query(
		`delete from event_series where id in (select series_id from events where title like 'Robotics project%' and series_id is not null)`,
	);
	await db.query(`delete from events where title like 'Robotics project%'`);
	await db.query('delete from users where email = $1', [EMAIL]);
}

async function signIn(): Promise<string> {
	const { rows } = await db.query<{ id: string }>('insert into users (name, email) values ($1, $2) returning id', [
		'Jordan Lee',
		EMAIL,
	]);
	const userId = rows[0]!.id;
	await db.query(
		`insert into members (user_id, first_name, last_name, officer_status, officer_role, administrator,
			date_of_birth, personal_email, ucf_email, major, gender, graduation_year)
		 values ($1, 'Jordan', 'Lee', true, 'Workshop Chair', true, '2004-01-01', $2, 'walkthrough-admin@ucf.edu',
			'Computer Engineering (BSCpE)', 'PNTS', 2027)`,
		[userId, EMAIL],
	);
	const token = `walkthrough-recurring-${Date.now()}`;
	await db.query("insert into sessions (session_token, user_id, expires) values ($1, $2, now() + interval '1 day')", [
		token,
		userId,
	]);
	return token;
}

/** Caption bar for the video (hidden while taking the still frames — the GIF adds its own). */
async function caption(page: Page, text: string) {
	await page.evaluate((t) => {
		let el = document.getElementById('wt-caption');
		if (!el) {
			el = document.createElement('div');
			el.id = 'wt-caption';
			el.style.cssText =
				'position:fixed;left:0;right:0;top:0;z-index:2147483647;background:#0c0a09;color:#fff;' +
				'font:600 20px Segoe UI,system-ui,sans-serif;padding:12px 20px;border-bottom:3px solid #ffc72c;pointer-events:none';
			document.body.appendChild(el);
		}
		el.textContent = t;
	}, text);
}

const captions: { file: string; caption: string }[] = [];
async function shot(page: Page, text: string, linger = 1800) {
	await page.waitForLoadState('networkidle').catch(() => {});
	await page.waitForTimeout(400);
	await page.evaluate(() => {
		const el = document.getElementById('wt-caption');
		if (el) el.style.visibility = 'hidden';
	});
	const file = `${String(captions.length + 1).padStart(2, '0')}.png`;
	await page.screenshot({ path: join(OUT, file) });
	captions.push({ file, caption: text });
	console.log(`  ${file}  ${text}`);
	await caption(page, text);
	await page.evaluate(() => {
		const el = document.getElementById('wt-caption');
		if (el) el.style.visibility = 'visible';
	});
	await page.waitForTimeout(linger); // keep it on screen in the video
}

async function main() {
	rmSync(OUT, { recursive: true, force: true });
	mkdirSync(OUT, { recursive: true });
	await cleanup();
	const token = await signIn();
	const browser = await chromium.launch();
	const url = new URL(BASE_URL);
	const ctx = await browser.newContext({
		viewport: { width: 1280, height: 800 },
		ignoreHTTPSErrors: true,
		colorScheme: 'dark',
		timezoneId: 'America/New_York',
		recordVideo: { dir: OUT, size: { width: 1280, height: 800 } },
	});
	await ctx.addCookies([
		{
			name: url.protocol === 'https:' ? '__Secure-next-auth.session-token' : 'next-auth.session-token',
			value: token,
			domain: url.hostname,
			path: '/',
			httpOnly: true,
			secure: url.protocol === 'https:',
			sameSite: 'Lax',
		},
	]);
	const page = await ctx.newPage();
	page.setDefaultTimeout(90_000);
	const pause = (ms = 700) => page.waitForTimeout(ms);

	try {
		// Warm the route so the recording doesn't open on a compile spinner.
		await page.goto(`${BASE_URL}/admin/events`);
		await page.getByRole('button', { name: '+ New event' }).waitFor();
		await shot(page, 'Admin → Events');

		await page.getByRole('button', { name: '+ New event' }).click();
		const form = page.getByRole('dialog').first();
		await form.waitFor();
		await form.locator('#title').pressSequentially(TITLE, { delay: 25 });
		await form.locator('#location').pressSequentially('ENG2 102', { delay: 25 });
		await form.locator('#description').pressSequentially('Weekly build night for the robotics project. All levels welcome.', {
			delay: 10,
		});
		await form.locator('#startTime').fill('2027-01-14T18:00');
		await form.locator('#endTime').fill('2027-01-14T20:00');
		await form.locator('#labelId').selectOption({ label: 'Technical Workshop' });
		await pause();
		await shot(page, 'New event: Thursday Jan 14, 6–8 PM');

		const repeat = form.locator('#repeat');
		await repeat.scrollIntoViewIfNeeded();
		await shot(page, 'Repeat: presets follow the date (Weekly on Thursday…)', 1200);

		await repeat.selectOption('custom');
		const custom = page.getByRole('dialog', { name: 'Custom recurrence' });
		await custom.waitFor();
		await shot(page, 'Custom… → every 1 week, on Thursday');
		await custom.getByRole('radio').nth(1).check(); // Ends: On
		await custom.getByLabel('Ends on').fill('2027-04-29');
		await pause();
		await shot(page, 'Ends on Apr 29 — the end of the semester');
		await custom.getByRole('button', { name: 'Done' }).click();
		await custom.waitFor({ state: 'detached' });
		await pause();
		await shot(page, 'Repeat now reads "Weekly on Thursday, until Apr 29, 2027"');

		await form.getByRole('button', { name: 'Create event' }).click();
		await form.waitFor({ state: 'detached' });
		await page.getByLabel('Search events').fill('Robotics');
		await page.getByRole('row', { name: /January 14, 2027/ }).waitFor();
		await pause();
		await shot(page, 'Saved: one event per Thursday, each marked ↻', 2400);
		await page.mouse.wheel(0, 700);
		await pause(900);
		await shot(page, '…through April 29 — 16 dates, each with its own page and check-in', 2400);

		const { rows: counted } = await db.query<{ n: number }>(
			'select count(*)::int as n from events where title = $1 and active',
			[TITLE],
		);
		console.log(`  (database: ${counted[0]!.n} active dates)`);

		// Spring break: delete just Mar 18.
		const mar18 = page.getByRole('row', { name: /March 18, 2027/ });
		await mar18.scrollIntoViewIfNeeded();
		await mar18.getByRole('button', { name: 'delete', exact: true }).click();
		await page.getByRole('button', { name: 'Archive event' }).waitFor();
		await shot(page, 'Spring break: delete only the Mar 18 date');
		await page.getByRole('button', { name: 'Archive event' }).click();
		await page.getByText('The rest of the series stays').waitFor();
		await pause();
		await shot(page, 'Mar 18 is gone; every other Thursday stays', 2000);

		const toRows = async () => {
			await page
				.getByRole('row', { name: /January 14, 2027/ })
				.evaluate((el) => el.scrollIntoView({ block: 'start' }));
			await page.evaluate(() => window.scrollBy(0, -60));
			await pause(500);
		};

		// This date only: Feb 4 is an off-site visit.
		await page.evaluate(() => window.scrollTo(0, 0));
		const feb4 = page.getByRole('row', { name: /February 4, 2027/ });
		await feb4.scrollIntoViewIfNeeded();
		await feb4.getByRole('button', { name: 'edit', exact: true }).click();
		let edit = page.getByRole('dialog').first();
		await edit.waitFor();
		await edit.locator('#location').fill('');
		await edit.locator('#location').pressSequentially('Off-site: Lockheed Martin visit', { delay: 30 });
		await pause();
		await shot(page, 'Feb 4 is an off-site visit: edit just that date');
		await edit.getByRole('button', { name: 'Save changes' }).click();
		let scope = page.getByRole('dialog', { name: 'Edit repeating event' });
		await scope.waitFor();
		await scope.getByLabel('This date only').check();
		await pause();
		await shot(page, 'Saving asks: this date only, or this date and following');
		await scope.getByRole('button', { name: 'OK' }).click();
		await scope.waitFor({ state: 'detached' });
		await page.getByRole('row', { name: /February 4, 2027/ }).filter({ hasText: 'Lockheed' }).waitFor();
		await toRows();
		await shot(page, 'Only Feb 4 changed (now its own event, no ↻); the rest stay in ENG2 102', 2600);

		// This date and following: the room moves to HEC 101 from Mar 4.
		const mar4 = page.getByRole('row', { name: /March 4, 2027/ });
		await mar4.getByRole('button', { name: 'edit', exact: true }).click();
		edit = page.getByRole('dialog').first();
		await edit.waitFor();
		await edit.locator('#location').fill('');
		await edit.locator('#location').pressSequentially('HEC 101', { delay: 40 });
		await edit.getByRole('button', { name: 'Save changes' }).click();
		scope = page.getByRole('dialog', { name: 'Edit repeating event' });
		await scope.waitFor();
		await scope.getByLabel('This date and following').check();
		await pause();
		await shot(page, 'From Mar 4 the room changes: "This date and following"');
		await scope.getByRole('button', { name: 'OK' }).click();
		await scope.waitFor({ state: 'detached' });
		await page.getByRole('row', { name: /April 29, 2027/ }).filter({ hasText: 'HEC 101' }).waitFor();
		await toRows();
		await shot(page, 'Before Mar 4: ENG2 102. Mar 4 on: HEC 101', 2600);

		// One date's public page.
		const { rows: one } = await db.query<{ number: number }>(
			`select number from events where title = $1 and start_time = '2027-02-11T23:00:00Z'`,
			[TITLE],
		);
		await page.goto(`${BASE_URL}/events/${one[0]!.number}`);
		await page.waitForLoadState('networkidle');
		await shot(page, 'Each date is a normal event page (Feb 11 shown)', 2600);
	} finally {
		await ctx.close(); // flushes the video
		await browser.close();
		await cleanup();
		await db.end();
	}

	writeFileSync(join(OUT, 'captions.json'), JSON.stringify(captions, null, 2));
	const video = readdirSync(OUT).find((f) => f.endsWith('.webm'));
	if (video) renameSync(join(OUT, video), join(OUT, 'walkthrough.webm'));
	console.log(`\n${captions.length} frames + walkthrough.webm in ${OUT}`);
}

main().catch(async (err) => {
	console.error(err);
	process.exitCode = 1;
});
