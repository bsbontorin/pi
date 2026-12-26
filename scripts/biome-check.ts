// Run Biome on every file, or on changed files with --changed.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const MAX_CHANGED = 500;
const write = process.argv.includes("--write");
const changed = process.argv.includes("--changed") ? changedFiles() : undefined;
if (changed?.length === 0) process.exit(0);

function changedFiles(): string[] | undefined {
	const git = (...args: string[]): string[] | undefined => {
		const result = spawnSync("git", args, { encoding: "utf8" });
		return result.status === 0 ? result.stdout.split("\n").filter(Boolean) : undefined;
	};
	const [base] = git("merge-base", "origin/main", "HEAD") ?? [];
	if (base === undefined) return undefined;
	const files = new Set([
		...(git("diff", "--name-only", "--relative", "--diff-filter=d", base) ?? []),
		...(git("ls-files", "--others", "--exclude-standard") ?? []),
	]);
	return files.size > MAX_CHANGED ? undefined : [...files];
}

const biomeBin = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");
const paths = changed === undefined ? ["."] : ["--no-errors-on-unmatched", "--files-ignore-unknown=true", ...changed];
const args = ["check", "--error-on-warnings", ...(write ? ["--write"] : []), ...paths];
const result = spawnSync(process.execPath, [biomeBin, ...args], { stdio: "inherit" });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
