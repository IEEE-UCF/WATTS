// Point the local app at the production mirror, or back at your dev database.
//
//   pnpm mirror:use                  # use database "watts_mirror"
//   pnpm mirror:use -- --db=<name>   # use another restored mirror
//   pnpm mirror:use -- --dev         # back to the dev database from ./.env
//   pnpm mirror:use -- --status      # show which one is active (and how old the mirror is)
//
// It only edits a clearly marked block at the end of ./.env.local (which overrides ./.env
// for the website, scripts, drizzle-kit and the bot). Restart the dev server after switching.
//
// The block also turns DISCORD_EVENT_SYNC_ENABLED off: the bot's orphan cleanup deletes
// Discord events its database doesn't know about, and the mirror is a stale copy pointed at
// the real server.

import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { args, describeMirrorAge, isLocalUrl, readEnvFile, readMirrorInfo, withDatabase } from './common';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ENV_LOCAL = join(ROOT, '.env.local');
const START = '# >>> watts mirror (managed by `pnpm mirror:use`) >>>';
const END = '# <<< watts mirror <<<';

/** Members count + age lines for a mirror database, or null if it isn't there / isn't loaded. */
async function probe(url: string): Promise<{ members: number; age: string[] } | null> {
	const sql = postgres(url, { max: 1, connect_timeout: 5, onnotice: () => {} });
	try {
		const [{ n }] = await sql`select count(*)::int as n from members`;
		return { members: Number(n), age: describeMirrorAge(await readMirrorInfo(sql)) };
	} catch {
		return null;
	} finally {
		await sql.end();
	}
}

async function main() {
	const a = args();
	const local = readEnvFile(join(ROOT, '.env'));
	if (!local.DATABASE_URL || !isLocalUrl(local.DATABASE_URL)) throw new Error('DATABASE_URL in ./.env is not local.');
	const current = existsSync(ENV_LOCAL) ? readFileSync(ENV_LOCAL, 'utf8') : '';
	const start = current.indexOf(START);
	const end = current.indexOf(END);
	const without = start === -1 ? current : `${current.slice(0, start)}${current.slice(end + END.length)}`.replace(/\n{3,}/g, '\n\n');
	const active = start === -1 ? null : /DATABASE_URL=\S*\/([a-z0-9_]+)/.exec(current.slice(start, end))?.[1];
	const devDb = new URL(local.DATABASE_URL).pathname.slice(1);

	if (a.flag('status')) {
		if (!active) {
			console.log(`Using your dev database "${devDb}".`);
			return;
		}
		const found = await probe(withDatabase(local.DATABASE_URL, active));
		console.log(`Using the mirror database "${active}".`);
		console.log(found ? found.age.join('\n') : `  ! it isn't loaded — run \`pnpm mirror:refresh\`.`);
		return;
	}
	if (a.flag('dev')) {
		// Leave no empty .env.local behind if the mirror block was all it held.
		if (without.trim()) writeFileSync(ENV_LOCAL, `${without.trimEnd()}\n`);
		else if (existsSync(ENV_LOCAL)) unlinkSync(ENV_LOCAL);
		console.log(`Switched to your dev database "${devDb}". Restart the dev server.`);
		return;
	}
	const db = a.str('db', 'watts_mirror')!;
	const url = withDatabase(local.DATABASE_URL, db);
	const found = await probe(url);
	if (!found) throw new Error(`Database "${db}" isn't ready — run \`pnpm mirror:restore\` first.`);
	console.log(`Mirror "${db}" found (${found.members} members).\n${found.age.join('\n')}`);
	const block = [
		START,
		'# Switch back with: pnpm mirror:use -- --dev',
		`DATABASE_URL=${url}`,
		'# The bot would delete real Discord events the mirror does not know about.',
		'DISCORD_EVENT_SYNC_ENABLED=false',
		END,
		'',
	].join('\n');
	writeFileSync(ENV_LOCAL, `${without.trimEnd() ? `${without.trimEnd()}\n\n` : ''}${block}`);
	console.log(`Switched to the mirror "${db}" (Discord event sync off). Restart the dev server.`);
}

main().catch((err) => {
	console.error(err instanceof Error ? err.message : err);
	process.exitCode = 1;
});
