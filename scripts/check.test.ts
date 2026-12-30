import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { check } from "./check.ts";

const cwd = process.cwd();
const checker = fileURLToPath(new URL("./check.ts", import.meta.url));
const checkerArgs = ["--model-type-comparisons"];

test("check succeeds only when every subprocess succeeds", async () => {
	assert.equal(await check([["success", cwd, ["-e", "process.exit(0)"]]]), 0);
	assert.equal(
		await check([
			["success", cwd, ["-e", "process.exit(0)"]],
			["failure", cwd, ["-e", "process.exit(37)"]],
		]),
		1,
	);
});

test("check fails when a subprocess cannot start", async () => {
	assert.equal(await check([["missing executable", cwd, []]], "/nonexistent/check-runner-executable"), 1);
	assert.equal(await check([["missing directory", "/nonexistent/check-runner-directory", []]]), 1);
});

test("check fails when a subprocess terminates by signal", async () => {
	assert.equal(await check([["signal", cwd, ["-e", "process.kill(process.pid, 'SIGTERM')"]]]), 1);
});

test("model type comparison check detects tracked and untracked candidates without scanning ignored, deleted or excluded files", () => {
	const root = mkdtempSync(join(tmpdir(), "pi model type "));
	const put = (name: string, content: string) => {
		const path = join(root, name);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	};
	try {
		execFileSync("git", ["init", "-q"], { cwd: root });
		put(".gitignore", "packages/ai/src/ignored.ts\n");
		put("packages/ai/src/tracked.ts", "model.type === 'chat'\nmodel.type !== \"chat\"\n");
		put("packages/ai/src/deleted.ts", "model.type === 'chat'\n");
		execFileSync("git", ["add", "packages/ai/src/tracked.ts", "packages/ai/src/deleted.ts"], { cwd: root });
		rmSync(join(root, "packages/ai/src/deleted.ts"));
		put("packages/ai/src/path with spaces.ts", "'chat' == model?.type\n\"chat\" != model.type\n");
		put("packages/ai/src/ignored.ts", "model.type === 'chat'\n");
		put("packages/ai/src/models.generated.ts", "model.type === 'chat'\n");
		put("packages/ai/src/custom.models.ts", "model.type === 'chat'\n");
		put("packages/ai/test/test-sessions.ts", "model.type === 'chat'\n");
		put("outside.ts", "model.type === 'chat'\n");
		put("packages/ai/src/safe.ts", "model.type === 'embedding'\nisModelType(model, 'chat')\n");
		const result = spawnSync(process.execPath, [checker, ...checkerArgs], { cwd: root, encoding: "utf8" });
		assert.equal(result.status, 1, result.stderr);
		for (const expected of ["tracked.ts:1:", "tracked.ts:2:", "path with spaces.ts:1:", "path with spaces.ts:2:"]) {
			assert.ok(result.stderr.includes(expected), result.stderr);
		}
		assert.doesNotMatch(
			result.stderr,
			/ignored\.ts:|deleted\.ts:|models\.generated\.ts:|custom\.models\.ts:|test-sessions\.ts:|outside\.ts:|safe\.ts:/,
		);
		assert.match(result.stderr, /Chat models may omit type/);
		assert.equal(result.stdout, "");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("model type comparison check succeeds for clean candidates and fails outside a Git repository", () => {
	const root = mkdtempSync(join(tmpdir(), "pi model type "));
	try {
		let result = spawnSync(process.execPath, [checker, ...checkerArgs], { cwd: root, encoding: "utf8" });
		assert.notEqual(result.status, 0);
		execFileSync("git", ["init", "-q"], { cwd: root });
		mkdirSync(join(root, "packages/ai/src"), { recursive: true });
		writeFileSync(join(root, "packages/ai/src/safe.ts"), "isModelType(model, 'chat')\n");
		result = spawnSync(process.execPath, [checker, ...checkerArgs], { cwd: root, encoding: "utf8" });
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stderr, "");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
