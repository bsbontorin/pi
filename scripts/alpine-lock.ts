import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

type LockEntry = {
	os?: string[];
	libc?: string[];
	optional?: boolean;
	extraneous?: boolean;
	dependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
};

type Lockfile = { packages: Record<string, LockEntry> };

function permits(values: string[] | undefined, target: string): boolean {
	if (!values) return true;
	if (values.includes(`!${target}`)) return false;
	const allowed = values.filter((value) => !value.startsWith("!"));
	return allowed.length === 0 || allowed.includes(target);
}

/** Remove entries that npm marked as outside the dependency graph. */
export function pruneExtraneousLock(lock: Lockfile): number {
	let removed = 0;
	for (const [path, entry] of Object.entries(lock.packages)) {
		if (entry.extraneous) {
			delete lock.packages[path];
			removed++;
		}
	}
	return removed;
}

/** Remove optional packages that cannot run on Alpine, and their optional dependency edges. */
export function pruneAlpineLock(lock: Lockfile): number {
	const removed = new Set<string>();
	for (const [path, entry] of Object.entries(lock.packages)) {
		const name = path.split("node_modules/").at(-1)!;
		const incompatible =
			!permits(entry.os, "linux") ||
			!permits(entry.libc, "musl") ||
			/^@biomejs\/cli-linux-(?:x64|arm64)$/.test(name);
		if (!incompatible) continue;
		if (!entry.optional) throw new Error(`Non-optional package is incompatible with Alpine: ${path}`);
		removed.add(name);
		delete lock.packages[path];
	}
	for (const [path, entry] of Object.entries(lock.packages)) {
		const name = path.split("node_modules/").at(-1)!;
		if (path.includes("node_modules/") && removed.has(name)) {
			throw new Error(`Cannot safely prune ${name}: a compatible copy remains at ${path}`);
		}
		for (const name of removed) {
			if (Object.hasOwn(entry.dependencies ?? {}, name)) {
				throw new Error(`${path} requires incompatible package ${name}`);
			}
			if (entry.optionalDependencies) delete entry.optionalDependencies[name];
		}
	}
	return removed.size;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const mode = process.argv[2];
	if (process.argv.length !== 3 || (mode !== "--check" && mode !== "--write")) {
		console.error("Usage: node scripts/alpine-lock.ts --check|--write");
		process.exitCode = 2;
	} else {
		const files = ["package-lock.json"];
		const results = files.map((file) => {
			const path = new URL(`../${file}`, import.meta.url);
			const original = readFileSync(path, "utf8");
			const lock = JSON.parse(original) as Lockfile;
			const indent = original.match(/^([ \t]+)"/m)?.[1] ?? "\t";
			const extraneous = pruneExtraneousLock(lock);
			const removed = pruneAlpineLock(lock);
			return { file, path, original, removed, extraneous, result: `${JSON.stringify(lock, null, indent)}\n` };
		});
		for (const { file, path, original, removed, extraneous, result } of results) {
			if (mode === "--write") {
				if (result !== original) writeFileSync(path, result);
				console.log(
					`${file}: removed ${removed} non-Alpine optional packages and ${extraneous} extraneous entries.`,
				);
			} else if (result !== original) {
				console.error(
					`${file} contains incompatible or extraneous entries; run node scripts/alpine-lock.ts --write`,
				);
				process.exitCode = 1;
			} else {
				console.log(`${file}: Alpine lock is up to date.`);
			}
		}
	}
}
