import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assertGateExpectations, sentryGates } from "./sentry-gates.ts";

type Expectation = string | RegExp;
type Gate = { name: string; uuid: string };
type ParsedGates = {
	public: string[];
	inside: string[];
	commands: string[];
	mapping: Gate[];
};

function parseGates(source: string): ParsedGates {
	return sentryGates(source) as ParsedGates;
}

// Each dispatch case needs its own assertion, including build's smoke checks.
const expectations: Record<string, Expectation[]> = {
	build: [/^node:-e .*linux-platform-x11\.node/, "node:packages/coding-agent/dist/bundle/cli.js --version"],
	check: ["npm:run check"],
	"test-scripts": ["npm:run test:scripts"],
	"test-tui": ["npm:run test --workspace packages/tui"],
	"test-agent": [
		"setpriv:--bounding-set=-dac_override,-dac_read_search --no-new-privs ./test.sh sh -c node scripts/check-test-permissions.ts && exec node node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-coding-agent --project pi-coding-agent-isolated --maxWorkers 2",
	],
	"test-agent-core": [
		"node:node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-agent-core --maxWorkers 2",
	],
	"test-ai": ["node:node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-ai --maxWorkers 2"],
	"test-codemode": ["node:node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-codemode --maxWorkers 2"],
	"test-mcp": ["node:node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-mcp --maxWorkers 2"],
	"test-mcp-conformance": ["npm:run test:mcp-conformance"],
	"test-schema": ["node:node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-schema --maxWorkers 2"],
	"test-telemetry": [
		"node:node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-telemetry --maxWorkers 2",
	],
};

test("each inside gate has explicit command expectations", () => {
	const source = readFileSync(sentry, "utf8");
	assertGateExpectations(source, expectations);
	assert.throws(
		() => assertGateExpectations(source, { ...expectations, extra: ["example"] }),
		/expectation gates differ/,
	);
});

const sentry = fileURLToPath(new URL("../sentry", import.meta.url));
const root = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");

test("each build, check and test gate starts the matching CI container and entrypoint", () => {
	const dir = mkdtempSync(join(tmpdir(), "sentry-"));
	try {
		const docker = join(dir, "docker");
		const capture = join(dir, "args");
		writeFileSync(docker, '#!/bin/sh\nprintf "%s\\n" "$@" > "$SENTRY_TEST_ARGS"\n');
		chmodSync(docker, 0o755);
		for (const gate of parseGates(readFileSync(sentry, "utf8")).public) {
			const flag = `--${gate}`;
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
				"inside",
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
		// test.sh uses /usr/bin/env bash; the minimal host used for this unit test
		// does not provide bash, so model that prerequisite without recording an
		// implementation detail as part of the gate command contract.
		const bash = join(dir, "bash");
		writeFileSync(bash, '#!/bin/sh\nif [ "$1" = "./test.sh" ]; then shift; exec "$@"; fi\nexit 0\n');
		chmodSync(bash, 0o755);
		assertGateExpectations(readFileSync(sentry, "utf8"), expectations);
		for (const { name, uuid } of parseGates(readFileSync(sentry, "utf8")).mapping) {
			const expected = expectations[name];
			const flag = `--${uuid}`;
			writeFileSync(capture, "");
			execFileSync(sentry, ["inside", flag], {
				env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
			});
			const commands = readFileSync(capture, "utf8").trimEnd().split("\n");
			assert.deepEqual(
				commands.slice(0, 4),
				[
					"apk:add --no-cache bash git ripgrep fd icu-data-full build-base libxcb-dev procps setpriv",
					"git:config --global --add safe.directory /work",
					"npm:ci --ignore-scripts",
					"npm:run build",
				],
				flag,
			);
			assert.equal(commands.length, 4 + expected.length, flag);
			for (const [index, command] of expected.entries()) {
				if (command instanceof RegExp) assert.match(commands[index + 4], command, flag);
				else assert.equal(commands[index + 4], command, flag);
			}
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("container instructions use the same Alpine CI image and checkout build", () => {
	const source = readFileSync(sentry, "utf8");
	const docs = readFileSync(join(root, "packages/coding-agent/docs/containerization.md"), "utf8");
	const image = source.match(/node:[\w.-]+-alpine[\w.-]+@sha256:[0-9a-f]{64}/)?.[0];
	assert.ok(image, "sentry must pin its Alpine image");
	assert.ok(docs.includes(image), "container instructions must use the same image");
	for (const command of ["--platform linux/amd64", "npm ci --ignore-scripts", "npm run build", "dist/bundle/cli.js"]) {
		assert.ok(docs.includes(command), `missing ${command}`);
	}
	assert.doesNotMatch(docs, /bookworm|apt-get|npm install -g/);
});

test("unknown flags fail", () => {
	const result = spawnSync(sentry, ["--unknown"], { encoding: "utf8" });
	assert.equal(result.status, 2);
	assert.match(result.stderr, /Usage/);
});

test("help lists every gate and invalid or legacy flags are rejected", () => {
	const result = spawnSync(sentry, ["help"], { encoding: "utf8" });
	assert.equal(result.status, 0);
	for (const gate of parseGates(readFileSync(sentry, "utf8")).mapping)
		assert.ok(result.stdout.includes(`${gate.name} --${gate.uuid}`));
	const legacy = Object.keys(expectations).map((name) => [`--${name}`]);
	for (const args of [
		...legacy,
		["--help"],
		["-h"],
		["--inside"],
		["--unknown"],
		["help", "extra"],
		["inside", "--build"],
	]) {
		assert.equal(spawnSync(sentry, args, { encoding: "utf8" }).status, 2, args.join(" "));
	}
});
