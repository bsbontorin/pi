import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const sentry = fileURLToPath(new URL("../sentry", import.meta.url));
const root = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");

test("each build, check and test gate starts the matching CI container and entrypoint", () => {
	const dir = mkdtempSync(join(tmpdir(), "sentry-"));
	try {
		const docker = join(dir, "docker");
		const capture = join(dir, "args");
		writeFileSync(docker, '#!/bin/sh\nprintf "%s\\n" "$@" > "$SENTRY_TEST_ARGS"\n');
		chmodSync(docker, 0o755);
		for (const flag of ["--build", "--check", "--test-scripts", "--test-tui", "--test-agent", "--test-agent-core", "--test-ai", "--test-codemode", "--test-mcp", "--test-schema", "--test-telemetry"]) {
			execFileSync(sentry, [flag], {
				env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, SENTRY_TEST_ARGS: capture },
			});
			assert.deepEqual(readFileSync(capture, "utf8").trimEnd().split("\n"), [
			"run",
			"--rm",
			"--platform",
			"linux/amd64",
			"-e",
			"CI=true",
			"-v",
			`${root}:/work`,
			"-w",
			"/work",
			"node:26.13.1-alpine3.23@sha256:39d8c143e60e99ae98f014bebea1e72fc96d3c9bdf9504bc3a27af5c05bfa39f",
				"./sentry",
				"--inside",
				flag,
			]);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("unknown flags fail", () => {
	const result = spawnSync(sentry, ["--unknown"], { encoding: "utf8" });
	assert.equal(result.status, 2);
	assert.match(result.stderr, /Usage/);
});
