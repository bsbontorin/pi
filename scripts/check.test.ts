import assert from "node:assert/strict";
import { test } from "node:test";
import { check } from "./check.ts";

const cwd = process.cwd();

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
