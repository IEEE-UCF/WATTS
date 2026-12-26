// Bring the local mirror up to date in one go:
//   1. prod:backup     (read-only snapshot of production)
//   2. mirror:restore  (that snapshot → local database "watts_mirror" + MinIO)
//   3. mirror:use      (point ./.env.local at it)
//   4. pnpm db:migrate (this branch's migrations newer than production, e.g. 0017_…)
// then prints the backup's timestamp and row counts.
//
//   pnpm mirror:refresh
//   pnpm mirror:refresh -- --skip-files        # database only
//   pnpm mirror:refresh -- --scrub             # anonymised mirror (see restore.ts)
//   pnpm mirror:refresh -- --db=<name> --dest=… --source-env=… --skip-private
//
// db:migrate runs AFTER mirror:use on purpose: drizzle-kit reads DATABASE_URL from
// ./.env.local, which only points at the mirror once mirror:use has written its block.
// Any earlier, it would migrate your dev database instead.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseDotenv } from 'dotenv';
import postgres from 'postgres';
import {
	args,
	DEFAULT_DEST,
	describeMirrorAge,
	fmtStamp,
	ident,
	isLocalUrl,
	latestSnapshot,
	readEnvFile,
	readManifest,
	readMirrorInfo,
	withDatabase,
} from './common';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, '..');
const ROOT = join(PKG, '..', '..');
const a = args();
const dest = a.str('dest', DEFAULT_DEST)!;
const db = a.str('db', 'watts_mirror')!;

/** The given `--flag` / `--key=value` arguments, as typed, to hand on to a step. */
function passOn(...keys: string[]): string[] {
	return process.argv.slice(2).filter((x) => x.startsWith('--') && keys.includes(x.slice(2).split('=')[0]));
}

function step(n: number, title: string) {
	console.log(`\n━━━ ${n}/4 ${title} ━━━\n`);
}

function check(what: string, r: ReturnType<typeof spawnSync>) {
	if (r.error) throw r.error;
	if (r.status !== 0) throw new Error(`${what} failed (exit ${r.status ?? r.signal}) — stopped here.`);
}

/** One of this package's scripts, in a child process (each ends with process.exitCode on failure). */
function runScript(script: string, argv: string[]) {
	check(script, spawnSync(process.execPath, ['--import', 'tsx', join(HERE, script), ...argv], { cwd: PKG, stdio: 'inherit' }));
}

/** DATABASE_URL as drizzle-kit will see it: ./.env, then ./.env.local on top (see @watts/config/load-env). */
function effectiveDatabaseUrl(): string | undefined {
	const read = (f: string) => (existsSync(join(ROOT, f)) ? parseDotenv(readFileSync(join(ROOT, f), 'utf8')) : {});
	return read('.env.local').DATABASE_URL ?? read('.env').DATABASE_URL;
}

async function main() {
	// Check the local side first, so a missing ./.env doesn't cost a full production backup.
	const local = readEnvFile(join(ROOT, '.env'));
	if (!local.DATABASE_URL || !isLocalUrl(local.DATABASE_URL)) throw new Error('Refusing: DATABASE_URL in ./.env is not a local database.');
	const mirrorUrl = withDatabase(local.DATABASE_URL, db);
	let before: string | null = null;
	try {
		before = latestSnapshot(dest);
	} catch {
		// first backup
	}

	step(1, 'backup production (read-only)');
	runScript('backup.ts', passOn('skip-files', 'skip-private', 'dest', 'source-env'));
	const snapshot = latestSnapshot(dest);
	if (snapshot === before) throw new Error(`The backup didn't produce a new snapshot in ${dest} — stopped here.`);

	step(2, `restore into "${db}"`);
	runScript('restore.ts', [`--from=${snapshot}`, ...passOn('skip-files', 'scrub', 'db', 'dest')]);

	step(3, `point the app at "${db}"`);
	runScript('use.ts', passOn('db'));

	step(4, 'pnpm db:migrate');
	const target = effectiveDatabaseUrl();
	if (!target || !isLocalUrl(target) || new URL(target).pathname.slice(1) !== db) {
		throw new Error(`Refusing to migrate: ./.env.local doesn't point at the local "${db}" database.`);
	}
	// .env.local overrides process.env anyway; dropping it here just keeps a stray shell value out.
	const env = { ...process.env };
	delete env.DATABASE_URL;
	check('pnpm db:migrate', spawnSync('pnpm --filter @watts/db db:migrate', { cwd: ROOT, stdio: 'inherit', shell: true, env }));

	// summary ---------------------------------------------------------------------------
	const m = readManifest(snapshot);
	const sql = postgres(mirrorUrl, { max: 1, onnotice: () => {} });
	try {
		const tables = new Set(
			(await sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`).map((r) =>
				String(r.table_name),
			),
		);
		const width = Math.max(...m.tables.map((t) => t.name.length));
		console.log(`\n━━━ mirror "${db}" refreshed ━━━\n`);
		console.log(`Backup ${basename(snapshot)} — taken ${fmtStamp(m.createdAt)} from ${m.source.dbHost}`);
		console.log(describeMirrorAge(await readMirrorInfo(sql)).join('\n'));
		console.log(`\n  ${'table'.padEnd(width)}  production  mirror`);
		for (const t of m.tables) {
			let mirror = '—';
			if (tables.has(t.name)) {
				const [{ n }] = await sql.unsafe(`select count(*)::int as n from ${ident(t.name)}`);
				mirror = String(n);
			}
			const notes = [mirror !== String(t.rows) && !t.note?.includes('not backed up') ? '! differs' : '', t.note ? `(${t.note})` : ''];
			console.log(`  ${t.name.padEnd(width)}  ${String(t.rows).padStart(10)}  ${mirror.padStart(6)}  ${notes.filter(Boolean).join(' ')}`.trimEnd());
		}
	} finally {
		await sql.end();
	}
	console.log('\nRestart the dev server. Back to your dev data: pnpm mirror:use -- --dev');
}

main().catch((err) => {
	console.error(`\n✗ ${err instanceof Error ? err.message : String(err)}`);
	process.exitCode = 1;
});
