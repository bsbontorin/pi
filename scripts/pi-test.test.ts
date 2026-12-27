import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const wrapper = join(repoRoot, "pi-test.sh");
const staticCredentialSource = readFileSync(join(repoRoot, "packages/ai/src/env-api-keys.ts"), "utf8");
const llamaProviderSource = readFileSync(
	join(repoRoot, "packages/coding-agent/src/extensions/llama/provider.ts"),
	"utf8",
);
const huggingfaceSource = readFileSync(
	join(repoRoot, "packages/coding-agent/src/extensions/llama/huggingface.ts"),
	"utf8",
);
const shellCredentialNames = [...readFileSync(wrapper, "utf8").matchAll(/^\s*unset ([A-Z][A-Z0-9_]*)$/gm)].map(
	(match) => match[1],
);
const staticCredentialNames = new Set(
	[...staticCredentialSource.matchAll(/["']([A-Z][A-Z0-9_]+)["']/g)].map((match) => match[1]),
);
const qwenCredentialNames = [
	...new Set(staticCredentialSource.match(/QWEN_TOKEN_PLAN_(?:TEAM(?:_CN)?|INDIVIDUAL(?:_CN)?)_API_KEY/g) ?? []),
].sort();
const expectedQwenCredentialNames = [
	"QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY",
	"QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY",
	"QWEN_TOKEN_PLAN_TEAM_API_KEY",
	"QWEN_TOKEN_PLAN_TEAM_CN_API_KEY",
].sort();

const staticCredentialPatterns = [
	/API_KEY$/,
	/TOKEN$/,
	/CREDENTIALS/,
	/^AWS_/,
	/^GOOGLE_CLOUD/,
	/^GCLOUD_/,
	/^AZURE_OPENAI_/,
];
const staticCredentialNamesRequiringUnset = [...staticCredentialNames].filter((name) =>
	staticCredentialPatterns.some((pattern) => pattern.test(name)),
);

type Fixture = {
	root: string;
	shell: string;
	argsFile: string;
	envFile: string;
	pidFile: string;
	env: NodeJS.ProcessEnv;
};

function findBash(): string {
	const shell = [
		"/usr/bin/bash",
		"/bin/bash",
		"/home/dev/.cache/pi-bin/bash",
		"/home/dev/.cache/pi-build/bin/bash",
	].find((candidate) => existsSync(candidate));
	if (!shell) throw new Error("bash is required to execute pi-test.sh");
	return shell;
}

function createFixture(exitCode: number): Fixture {
	const root = mkdtempSync(join(tmpdir(), "pi-test-wrapper-"));
	const bin = join(root, "bin");
	const temp = join(root, "tmp");
	mkdirSync(bin);
	mkdirSync(temp);

	const argsFile = join(root, "args");
	const envFile = join(root, "env");
	const pidFile = join(root, "pid");
	const fakeNodeScript = join(root, "fake-node.mjs");
	const fakeNode = join(bin, "node");
	writeFileSync(
		fakeNodeScript,
		`import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
if (args[0] === "-p") {
	process.stdout.write("file:///tmp/pi-test-fake-resolver.ts\\n");
	process.exit(0);
}

const names = process.env.PI_TEST_CREDENTIAL_NAMES.split(",");
writeFileSync(process.env.PI_TEST_ARGS, args.join("\\n") + "\\n");
writeFileSync(
	process.env.PI_TEST_ENV,
	[...names.map((name) => \`\${name}=\${process.env[name] ?? "<unset>"}\`), \`PI_TEST_MARKER=\${process.env.PI_TEST_MARKER ?? "<unset>"}\`].join("\\n") + "\\n",
);
if (process.env.PI_TEST_WAIT === "1") {
	writeFileSync(process.env.PI_TEST_PID, String(process.pid));
	setInterval(() => {}, 1_000);
} else {
	process.exit(Number(process.env.PI_TEST_EXIT));
}
`,
	);
	writeFileSync(fakeNode, '#!/bin/sh\nexec "$PI_TEST_NODE_RUNTIME" "$PI_TEST_NODE_SCRIPT" "$@"\n');
	chmodSync(fakeNode, 0o755);

	const env: NodeJS.ProcessEnv = {
		PATH: `${bin}:/usr/bin:/bin`,
		PWD: root,
		TMPDIR: temp,
		TMP: temp,
		TEMP: temp,
		LANG: "C",
		LC_ALL: "C",
		TZ: "UTC",
		PI_TEST_ARGS: argsFile,
		PI_TEST_ENV: envFile,
		PI_TEST_PID: pidFile,
		PI_TEST_EXIT: String(exitCode),
		PI_TEST_MARKER: "preserved-synthetic-marker",
		PI_TEST_NODE_RUNTIME: process.execPath,
		PI_TEST_NODE_SCRIPT: fakeNodeScript,
		PI_TEST_CREDENTIAL_NAMES: shellCredentialNames.join(","),
	};
	for (const name of shellCredentialNames) env[name] = `synthetic-${name}`;

	return { root, shell: findBash(), argsFile, envFile, pidFile, env };
}

function runFixture(fixture: Fixture, noEnv: boolean, ...forwarded: string[]) {
	return spawnSync(fixture.shell, [wrapper, ...(noEnv ? ["--no-env"] : []), ...forwarded], {
		encoding: "utf8",
		env: fixture.env,
	});
}

function readForwardedArguments(fixture: Fixture): string[] {
	return readFileSync(fixture.argsFile, "utf8").trimEnd().split("\n");
}

function readSyntheticEnvironment(fixture: Fixture): Map<string, string> {
	const values = new Map<string, string>();
	for (const line of readFileSync(fixture.envFile, "utf8").trimEnd().split("\n")) {
		const separator = line.indexOf("=");
		assert.notEqual(separator, -1, line);
		values.set(line.slice(0, separator), line.slice(separator + 1));
	}
	return values;
}

async function waitForPid(file: string): Promise<number> {
	return new Promise((resolvePid, reject) => {
		const timeout = setTimeout(() => {
			clearInterval(interval);
			reject(new Error(`Timed out waiting for ${file}`));
		}, 3_000);
		const interval = setInterval(() => {
			if (!existsSync(file)) return;
			clearInterval(interval);
			clearTimeout(timeout);
			const pid = Number(readFileSync(file, "utf8"));
			assert.ok(Number.isInteger(pid) && pid > 0, String(pid));
			resolvePid(pid);
		}, 10);
	});
}

function waitForClose(child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
	return new Promise((resolveClose) => {
		child.once("close", (code, signal) => resolveClose({ code, signal }));
	});
}

test("the shell unset list covers static credential declarations, including all Qwen and llama credentials", () => {
	assert.deepEqual(qwenCredentialNames, expectedQwenCredentialNames);
	assert.match(llamaProviderSource, /\bLLAMA_API_KEY\b/);
	assert.match(huggingfaceSource, /\bHF_TOKEN_PATH\b/);
	assert.equal(new Set(shellCredentialNames).size, shellCredentialNames.length);
	for (const name of [...qwenCredentialNames, "LLAMA_API_KEY", "HF_TOKEN_PATH"])
		assert.equal(shellCredentialNames.includes(name), true, name);
	for (const name of staticCredentialNamesRequiringUnset) {
		assert.equal(shellCredentialNames.includes(name), true, `${name} is declared in the provider code but not unset`);
	}
});

test("--no-env removes every declared credential, preserves arguments, and returns the CLI status", () => {
	const fixture = createFixture(37);
	try {
		const forwarded = ["prompt with spaces", "--model=synthetic", "unicode-✓"];
		const result = runFixture(fixture, true, ...forwarded);
		assert.equal(result.error, undefined);
		assert.equal(result.status, 37, result.stderr);
		assert.deepEqual(readForwardedArguments(fixture), [
			"--import",
			"file:///tmp/pi-test-fake-resolver.ts",
			join(repoRoot, "packages/coding-agent/src/cli.ts"),
			...forwarded,
		]);

		const environment = readSyntheticEnvironment(fixture);
		for (const name of shellCredentialNames) assert.equal(environment.get(name), "<unset>", name);
		assert.equal(environment.get("PI_TEST_MARKER"), "preserved-synthetic-marker");
	} finally {
		rmSync(fixture.root, { recursive: true, force: true });
	}
});

test("without --no-env, synthetic credentials and arguments are unchanged", () => {
	const fixture = createFixture(23);
	try {
		const forwarded = ["--synthetic", "argument with spaces"];
		const result = runFixture(fixture, false, ...forwarded);
		assert.equal(result.error, undefined);
		assert.equal(result.status, 23, result.stderr);
		assert.deepEqual(readForwardedArguments(fixture), [
			"--import",
			"file:///tmp/pi-test-fake-resolver.ts",
			join(repoRoot, "packages/coding-agent/src/cli.ts"),
			...forwarded,
		]);

		const environment = readSyntheticEnvironment(fixture);
		for (const name of shellCredentialNames) assert.equal(environment.get(name), `synthetic-${name}`, name);
	} finally {
		rmSync(fixture.root, { recursive: true, force: true });
	}
});

test("the wrapper execs the subprocess so SIGTERM reaches the final process", async () => {
	const fixture = createFixture(0);
	let child: ChildProcess | undefined;
	let fakePid: number | undefined;
	try {
		child = spawn(fixture.shell, [wrapper, "--no-env", "signal-test"], {
			env: { ...fixture.env, PI_TEST_WAIT: "1" },
			stdio: ["pipe", "pipe", "pipe"],
		});
		fakePid = await waitForPid(fixture.pidFile);
		assert.equal(fakePid, child.pid);
		const close = waitForClose(child);
		assert.equal(child.kill("SIGTERM"), true);
		const result = await close;
		assert.equal(result.code, null);
		assert.equal(result.signal, "SIGTERM");
		assert.throws(() => process.kill(fakePid as number, 0), { code: "ESRCH" });
	} finally {
		if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
		if (fakePid !== undefined) {
			try {
				process.kill(fakePid, 0);
				process.kill(fakePid, "SIGKILL");
			} catch {
				// The subprocess already exited; there is no owned process left to clean up.
			}
		}
		rmSync(fixture.root, { recursive: true, force: true });
	}
});
