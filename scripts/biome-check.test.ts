import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./biome-check.ts", import.meta.url));
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const biomeBin = createRequire(new URL("../package.json", import.meta.url)).resolve("@biomejs/biome/bin/biome");

function git(cwd: string, ...args: string[]): void {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
}

function run(cwd: string, ...args: string[]) {
	return spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" });
}

test("changed mode checks tracked and untracked files, ignores deletions, and supports write", (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "biome-check-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	git(cwd, "init", "-q");
	writeFileSync(join(cwd, "tracked.js"), "console.log(1);\n");
	writeFileSync(join(cwd, "deleted.js"), "const deleted = 1;\n");
	writeFileSync(join(cwd, ".gitignore"), "ignored.js\n");
	git(cwd, "add", ".");
	git(cwd, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "base");
	git(cwd, "update-ref", "refs/remotes/origin/main", "HEAD");
	rmSync(join(cwd, "deleted.js"));
	writeFileSync(join(cwd, "ignored.js"), "const = broken\n");
	assert.equal(run(cwd, "--changed").status, 0);
	writeFileSync(join(cwd, "tracked.js"), "console.log( 1 );\n");
	writeFileSync(join(cwd, "new.js"), "console.log( 2 );\n");
	assert.equal(run(cwd, "--changed").status, 1);
	assert.equal(run(cwd, "--changed", "--write").status, 0);
	assert.match(readFileSync(join(cwd, "tracked.js"), "utf8"), /console\.log\(1\)/);
	assert.match(readFileSync(join(cwd, "new.js"), "utf8"), /console\.log\(2\)/);
});

test("Biome processes package-files.ts from the configured scope", () => {
	const result = spawnSync(process.execPath, [biomeBin, "check", "--error-on-warnings", "scripts/package-files.ts"], {
		cwd: repoRoot,
		encoding: "utf8",
	});
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /Checked 1 file/);
});

test("changed mode falls back to the whole directory if merge-base is unavailable", (t) => {
	const cwd = mkdtempSync(join(tmpdir(), "biome-check-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	writeFileSync(join(cwd, "broken.js"), "const = broken\n");
	const result = run(cwd, "--changed");
	assert.equal(result.status, 1);
	assert.match(result.stderr + result.stdout, /broken\.js/);
});
