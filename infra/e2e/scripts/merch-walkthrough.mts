// Recorded walkthrough of the merch store, for reviewing the flow without clicking it
// yourself. Drives a running dev server with two synthetic accounts (a buyer and a
// non-executive officer), screenshots every step, and writes the frames plus a
// captions.json to infra/e2e/.walkthrough/merch/. Turn the frames into a GIF with
// scripts/frames-to-gif.py.
//
//   pnpm --filter @watts/web dev                                  # in another terminal
//   pnpm --filter @watts/e2e walkthrough:merch                    # BASE_URL defaults to https://localhost:3050
//   python infra/e2e/scripts/frames-to-gif.py infra/e2e/.walkthrough/merch
//
// Needs migration 0018 and a LOCAL database (refuses anything else). It removes its own
// accounts and orders before and after, returning the stock it reserved.

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page } from '@playwright/test';
import pg from 'pg';
import { loadRootEnv } from '@watts/config/load-env';

loadRootEnv();

const BASE_URL = process.env.BASE_URL ?? 'https://localhost:3050';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', '.walkthrough', 'merch');

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl || !['localhost', '127.0.0.1', '::1', 'postgres'].includes(new URL(dbUrl).hostname)) {
	console.error('Refusing to run: DATABASE_URL must point at a local database.');
	process.exit(1);
}
const db = new pg.Pool({ connectionString: dbUrl });

const PEOPLE = {
	buyer: { first: 'Alex', last: 'Rivera', email: 'walkthrough-buyer@watts.local', officer: false, role: null },
	officer: { first: 'Sam', last: 'Okafor', email: 'walkthrough-officer@watts.local', officer: true, role: 'Workshop Chair' },
} as const;
type Who = keyof typeof PEOPLE;

/** Remove the walkthrough accounts, handing back any stock their live orders held. */
async function cleanup() {
	const emails = Object.values(PEOPLE).map((p) => p.email);
	await db.query(
		`with live as (
			select i.variant_id, sum(i.quantity) as qty
			from merch_order_items i join merch_orders o on o.id = i.order_id
			join users u on u.id = o.user_id
			where u.email = any($1) and o.status not in ('denied', 'cancelled')
			group by i.variant_id
		)
		update merch_variants v set reserved = v.reserved - live.qty from live where v.id = live.variant_id`,
		[emails],
	);
	await db.query('delete from merch_orders where user_id in (select id from users where email = any($1))', [emails]);
	await db.query('delete from users where email = any($1)', [emails]); // cascades members, sessions
}

async function signIn(who: Who): Promise<string> {
	const p = PEOPLE[who];
	const { rows } = await db.query<{ id: string }>('insert into users (name, email) values ($1, $2) returning id', [
		`${p.first} ${p.last}`,
		p.email,
	]);
	const userId = rows[0]!.id;
	await db.query(
		`insert into members (user_id, first_name, last_name, officer_status, officer_role,
			date_of_birth, personal_email, ucf_email, major, gender, graduation_year)
		 values ($1, $2, $3, $4, $5, '2004-01-01', $6, $7, 'Computer Engineering (BSCpE)', 'PNTS', 2027)`,
		[userId, p.first, p.last, p.officer, p.role, p.email, p.email.replace('@watts.local', '@ucf.edu')],
	);
	const token = `walkthrough-${who}-${Date.now()}`;
	await db.query("insert into sessions (session_token, user_id, expires) values ($1, $2, now() + interval '1 day')", [
		token,
		userId,
	]);
	return token;
}

const captions: { file: string; caption: string }[] = [];
async function shot(page: Page, caption: string) {
	await page.waitForLoadState('networkidle');
	await page.waitForTimeout(400); // let dialogs / toasts settle
	const file = `${String(captions.length + 1).padStart(2, '0')}.png`;
	await page.screenshot({ path: join(OUT, file) });
	captions.push({ file, caption });
	console.log(`  ${file}  ${caption}`);
}

async function contextFor(browser: Awaited<ReturnType<typeof chromium.launch>>, token: string): Promise<BrowserContext> {
	const url = new URL(BASE_URL);
	const secure = url.protocol === 'https:';
	const ctx = await browser.newContext({
		viewport: { width: 1280, height: 800 },
		ignoreHTTPSErrors: true,
		colorScheme: 'dark',
	});
	await ctx.addCookies([
		{
			name: secure ? '__Secure-next-auth.session-token' : 'next-auth.session-token',
			value: token,
			domain: url.hostname,
			path: '/',
			httpOnly: true,
			secure,
			sameSite: 'Lax',
		},
	]);
	return ctx;
}

async function main() {
	rmSync(OUT, { recursive: true, force: true });
	mkdirSync(OUT, { recursive: true });
	await cleanup();
	const browser = await chromium.launch();
	try {
		const buyer = await (await contextFor(browser, await signIn('buyer'))).newPage();
		const officer = await (await contextFor(browser, await signIn('officer'))).newPage();
		buyer.setDefaultTimeout(60_000);
		officer.setDefaultTimeout(60_000);

		// ---- Buyer ----
		await buyer.goto(`${BASE_URL}/dashboard`);
		const card = buyer.getByRole('heading', { name: 'Merch store' });
		await card.scrollIntoViewIfNeeded();
		await buyer.evaluate(() => window.scrollBy(0, 200));
		await shot(buyer, 'Member dashboard: the new Merch store card');

		await buyer.getByRole('link', { name: 'Open merch store' }).click();
		await buyer.waitForURL('**/merch');
		await buyer.getByRole('button', { name: 'Request order' }).first().waitFor();
		await shot(buyer, '/merch: both shirts, $15, sizes S–XL');

		const jetBlack = buyer.getByRole('article').first();
		await jetBlack.getByRole('button', { name: 'M', exact: true }).click();
		await jetBlack.scrollIntoViewIfNeeded();
		await shot(buyer, 'Pick a size (sold-out sizes are crossed out and disabled)');

		await jetBlack.getByRole('button', { name: 'Request order' }).click();
		const dialog = buyer.getByRole('dialog');
		await dialog.waitFor();
		await shot(buyer, 'Order form: shirt, size, quantity, note, total');

		await dialog.getByRole('button', { name: '+ Add another shirt' }).click();
		await shot(buyer, 'Both shirts can go in one order');
		await dialog.getByRole('button', { name: 'Remove this shirt' }).last().click();

		await dialog.getByRole('button', { name: 'Request order' }).click();
		await dialog.waitFor({ state: 'detached' });
		await buyer.getByText('Request sent!').waitFor();
		await shot(buyer, 'Request sent — "Request order" is now locked (one open order)');

		await buyer.getByRole('heading', { name: 'My orders' }).scrollIntoViewIfNeeded();
		await shot(buyer, 'My orders: stage 1 of 4 — Requested');

		// ---- Officer ----
		await officer.goto(`${BASE_URL}/admin/merch`);
		await officer.getByRole('button', { name: 'Approve', exact: true }).waitFor();
		await shot(officer, 'Officer: /admin/merch — stock left and the request queue');

		await officer.getByRole('button', { name: /^All/ }).click();
		await officer.getByRole('button', { name: 'Approve', exact: true }).click();
		await officer.getByRole('button', { name: 'Mark paid' }).waitFor();
		await shot(officer, 'Approved — next: Mark paid (or Cancel / Undo)');

		await buyer.reload();
		await buyer.getByRole('heading', { name: 'My orders' }).scrollIntoViewIfNeeded();
		await shot(buyer, 'Buyer sees: Approved — pay an officer in person');

		await officer.getByRole('button', { name: 'Mark paid' }).click();
		await officer.getByRole('button', { name: 'Mark delivered' }).waitFor();
		await shot(officer, 'Paid — next: Mark delivered');

		await officer.getByRole('button', { name: 'Mark delivered' }).click();
		await officer.getByText('Delivered', { exact: true }).last().waitFor();
		await shot(officer, 'Delivered');

		await officer.getByRole('tab', { name: 'Catalog' }).click();
		await officer.getByRole('button', { name: 'Edit' }).first().click();
		await officer.getByText('Sizes & stock').scrollIntoViewIfNeeded();
		await shot(officer, 'Catalog CMS: name, price, photo, sizes & stock');

		await buyer.reload();
		await buyer.getByRole('heading', { name: 'My orders' }).scrollIntoViewIfNeeded();
		await shot(buyer, 'Buyer sees all four stages done');

		writeFileSync(join(OUT, 'captions.json'), JSON.stringify(captions, null, 2));
		console.log(`\n${captions.length} frames → ${OUT}`);
	} finally {
		await browser.close();
		await cleanup();
		await db.end();
	}
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
