// `npm run check`: the repository's package checks, side by side instead of one after another.
// Each step is a Node command (no shell). A step's output is printed
// in one piece once it ends, under its name; the run fails if any step failed.
// Biome checks only the files changed against origin/main (`biome-check.ts --changed`); CI and `--all` check every
// file.
// Usage: node scripts/check.ts [--all]
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// typescript's exports leave out its bin: found through its package.json, which they include.
const require = createRequire(import.meta.url);
const TSC = join(dirname(require.resolve("typescript/package.json")), "bin", "tsc");
const ROOT = process.cwd();

// tsc keeps what it checked in a build info file and rechecks only what an edit affects (5-6 s down to 1-2 s). The
// files live in the worktree's own node_modules/.cache (gitignored, one per worktree), so they never travel in git.
const CACHE = join(ROOT, "node_modules", ".cache", "check");
const BIOME_SCOPE = process.env.CI || process.argv.includes("--all") ? [] : ["--changed"];
const incremental = (name: string): string[] => ["--incremental", "--tsBuildInfoFile", join(CACHE, `${name}.tsbuildinfo`)];

type Step = [name: string, cwd: string, args: string[]];
type Result = { name: string; code: number };

/** Each step: a name, its folder and its arguments to Node. */
const STEPS: Step[] = [
	["biome", ROOT, ["scripts/biome-check.ts", ...BIOME_SCOPE]],
	["model type comparisons", ROOT, ["scripts/check-model-type-comparison.ts"]],
	["pinned deps", ROOT, ["scripts/check-pinned-deps.ts"]],
	["Alpine lock", ROOT, ["scripts/alpine-lock.ts", "--check"]],
	["runtime deps", ROOT, ["scripts/check-runtime-deps.ts"]],
	["ts imports", ROOT, ["scripts/check-ts-relative-imports.ts"]],
	["coding-agent install lock", ROOT, ["scripts/generate-coding-agent-install-lock.ts", "--check"]],
	["tsc", ROOT, [TSC, "--noEmit", ...incremental("root")]],
	["tsc export HTML", ROOT, [TSC, "--noEmit", "-p", "tsconfig.export-html.json", ...incremental("export-html")]],
	[
		"tsc coding-agent examples",
		ROOT,
		[TSC, "--noEmit", "-p", "packages/coding-agent/examples/tsconfig.json", ...incremental("examples")],
	],
];

/** Run every check concurrently and report failures in step order. */
export async function check(steps: Step[], executable = process.execPath): Promise<number> {
	const results = await Promise.all(steps.map(([name, cwd, args]) => run(name, cwd, args, executable)));
	const failed = results.filter((result) => result.code !== 0);
	for (const { name, code } of failed) console.error(`check failed: ${name} (exit ${code})`);
	return failed.length === 0 ? 0 : 1;
}

/** Runs one step, printing its output in one piece when it ends. */
function run(name: string, cwd: string, args: string[], executable: string): Promise<Result> {
	const started = performance.now();
	return new Promise((done) => {
		const child = spawn(executable, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
		const output: Buffer[] = [];
		child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => output.push(chunk));
		child.on("error", (error) => output.push(Buffer.from(`Unable to start check: ${error.message}\n`)));
		child.on("close", (code) => {
			const seconds = ((performance.now() - started) / 1000).toFixed(1);
			const text = Buffer.concat(output).toString().trimEnd();
			console.log(`── ${name} (${seconds} s)${code === 0 ? "" : `: exit ${code}`}${text === "" ? "" : `\n${text}`}`);
			done({ name, code: code ?? 1 });
		});
	});
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exit(await check(STEPS));
}
