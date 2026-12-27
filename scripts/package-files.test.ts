// Exercises the file operations used by package build scripts without touching build output.
import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./package-files.ts", import.meta.url));

function workspace(t: TestContext): string {
	const directory = mkdtempSync(join(tmpdir(), "pi-package-files-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

function run(directory: string, ...args: string[]): SpawnSyncReturns<string> {
	return spawnSync(process.execPath, [script, ...args], { cwd: directory, encoding: "utf8" });
}

test("clean removes directories and files and ignores missing paths", (t: TestContext) => {
	const directory = workspace(t);
	mkdirSync(join(directory, "dist", "nested"), { recursive: true });
	writeFileSync(join(directory, "dist", "nested", "file.js"), "output");
	writeFileSync(join(directory, "output.txt"), "output");
	assert.equal(run(directory, "clean", "dist", "output.txt", "missing").status, 0);
	assert.equal(existsSync(join(directory, "dist")), false);
	assert.equal(existsSync(join(directory, "output.txt")), false);
});

test("copy expands patterns, creates directories, and overwrites existing assets", (t: TestContext) => {
	const directory = workspace(t);
	mkdirSync(join(directory, "source assets"));
	writeFileSync(join(directory, "source assets", "dark.json"), "dark");
	writeFileSync(join(directory, "source assets", "light.json"), "light");
	writeFileSync(join(directory, "source assets", "ignored.txt"), "ignored");
	const args = ["copy", "source assets/*.json", "output/assets"];
	assert.equal(run(directory, ...args).status, 0);
	assert.equal(readFileSync(join(directory, "output/assets/dark.json"), "utf8"), "dark");
	assert.equal(readFileSync(join(directory, "output/assets/light.json"), "utf8"), "light");
	assert.equal(existsSync(join(directory, "output/assets/ignored.txt")), false);
	writeFileSync(join(directory, "source assets", "dark.json"), "updated");
	assert.equal(run(directory, ...args).status, 0);
	assert.equal(readFileSync(join(directory, "output/assets/dark.json"), "utf8"), "updated");
});

test("copy accepts multiple files and preserves directory names and nested contents", (t: TestContext) => {
	const directory = workspace(t);
	mkdirSync(join(directory, "docs", "nested"), { recursive: true });
	writeFileSync(join(directory, "docs", "nested", "guide.md"), "guide");
	writeFileSync(join(directory, "README.md"), "readme");
	assert.equal(run(directory, "copy", "docs", "README.md", "dist").status, 0);
	assert.equal(readFileSync(join(directory, "dist", "docs", "nested", "guide.md"), "utf8"), "guide");
	assert.equal(readFileSync(join(directory, "dist", "README.md"), "utf8"), "readme");
});

test("copy fails when an asset pattern matches nothing", (t: TestContext) => {
	const result = run(workspace(t), "copy", "missing/*.json", "dist");
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /No files match missing/);
});

test("executable adds executable bits without removing existing permissions", (t: TestContext) => {
	const directory = workspace(t);
	for (const name of ["cli.js", "rpc.js"]) writeFileSync(join(directory, name), "entry", { mode: 0o640 });
	const mode = statSync(join(directory, "cli.js")).mode;
	assert.equal(run(directory, "executable", "cli.js", "rpc.js").status, 0);
	assert.equal(statSync(join(directory, "cli.js")).mode & 0o777, (mode | 0o111) & 0o777);
	assert.equal(statSync(join(directory, "rpc.js")).mode & 0o111, 0o111);
});

test("copy handles absolute paths and asset names with spaces", (t: TestContext) => {
	const directory = workspace(t);
	const source = join(directory, "asset dir");
	const destination = join(directory, "output dir");
	mkdirSync(source);
	writeFileSync(join(source, "template file.html"), "<p>asset</p>");
	const result = run(directory, "copy", join(source, "*.html"), destination);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(readFileSync(join(destination, "template file.html"), "utf8"), "<p>asset</p>");
});

test("copy reports a destination that is a file", (t: TestContext) => {
	const directory = workspace(t);
	writeFileSync(join(directory, "asset.css"), "body {}");
	writeFileSync(join(directory, "not-a-directory"), "keep");
	const result = run(directory, "copy", "asset.css", "not-a-directory");
	assert.equal(result.status, 1);
	assert.match(result.stderr, /EEXIST|ENOTDIR/);
	assert.equal(readFileSync(join(directory, "not-a-directory"), "utf8"), "keep");
});

test("executable fails on a missing path without changing earlier permissions", (t: TestContext) => {
	const directory = workspace(t);
	writeFileSync(join(directory, "cli.js"), "entry", { mode: 0o600 });
	const result = run(directory, "executable", "missing", "cli.js");
	assert.equal(result.status, 1);
	assert.match(result.stderr, /ENOENT/);
	assert.equal(statSync(join(directory, "cli.js")).mode & 0o111, 0);
});

test("invalid commands and missing arguments fail", (t: TestContext) => {
	const directory = workspace(t);
	for (const args of [[], ["unknown", "dist"], ["clean"], ["copy", "dist"], ["executable"]]) {
		const result = run(directory, ...args);
		assert.notEqual(result.status, 0);
		assert.match(result.stderr, /Usage: package-files/);
	}
});
