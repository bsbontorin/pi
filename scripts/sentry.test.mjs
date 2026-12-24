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
			"-e",
			"GITHUB_ACTIONS=true",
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

test("inside gates run their corresponding commands after setup", () => {
	const dir = mkdtempSync(join(tmpdir(), "sentry-inside-"));
	try {
		const capture = join(dir, "commands");
		const quotedCapture = `'${capture.replaceAll("'", "'\\''")}'`;
		for (const command of ["apk", "git", "npm", "node", "setpriv"]) {
			const stub = join(dir, command);
			writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' "${command}:$*" >> ${quotedCapture}\n`);
			chmodSync(stub, 0o755);
		}
		const gates = [
			["--check", "npm:run check"],
			["--test-scripts", "npm:run test:scripts"],
			["--test-tui", "npm:run test --workspace packages/tui"],
			["--test-agent", "setpriv:--bounding-set=-dac_override,-dac_read_search --no-new-privs ./test.sh sh -c node scripts/check-test-permissions.mjs && exec node node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-coding-agent --project pi-coding-agent-isolated --maxWorkers 2"],
			["--test-agent-core", "node:node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-agent-core --maxWorkers 2"],
			["--test-ai", "node:node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-ai --maxWorkers 2"],
			["--test-codemode", "node:node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-codemode --maxWorkers 2"],
			["--test-mcp", "node:node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-mcp --maxWorkers 2"],
			["--test-schema", "node:node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-schema --maxWorkers 2"],
			["--test-telemetry", "node:node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-telemetry --maxWorkers 2"],
		];
		writeFileSync(capture, "");
		execFileSync(sentry, ["--inside", "--build"], {
			env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
		});
		const buildCommands = readFileSync(capture, "utf8").trimEnd().split("\n");
		assert.equal(buildCommands.length, 6);
		assert.match(buildCommands[4], /^node:-e .*linux-platform-x11\.node/);
		assert.equal(buildCommands[5], "node:packages/coding-agent/dist/bundle/cli.js --version");

		for (const [flag, expected] of gates) {
			writeFileSync(capture, "");
			execFileSync(sentry, ["--inside", flag], {
				env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
			});
			assert.deepEqual(readFileSync(capture, "utf8").trimEnd().split("\n"), [
				"apk:add --no-cache bash git ripgrep fd icu-data-full build-base libxcb-dev procps setpriv",
				"git:config --global --add safe.directory /work",
				"npm:ci --ignore-scripts",
				"npm:run build",
				expected,
			], flag);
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
