import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const wrapper = join(repoRoot, "test.sh");
const bashDirectory = ["/usr/bin", "/bin", "/home/dev/.cache/pi-bin", "/home/dev/.cache/pi-build/bin"].find(
	(directory) => existsSync(join(directory, "bash")),
);
if (!bashDirectory) throw new Error("bash is required to execute test.sh");
const exitCode = 37;

const testEnvNames = [
	"AWS_EC2_METADATA_DISABLED",
	"GIT_ASKPASS",
	"GIT_CONFIG_GLOBAL",
	"GIT_CONFIG_NOSYSTEM",
	"GIT_EDITOR",
	"GIT_SEQUENCE_EDITOR",
	"GIT_TERMINAL_PROMPT",
	"HOME",
	"LANG",
	"LC_ALL",
	"NPM_CONFIG_CACHE",
	"NPM_CONFIG_GLOBALCONFIG",
	"NPM_CONFIG_USERCONFIG",
	"NODE_COMPILE_CACHE",
	"NODE_EXTRA_CA_CERTS",
	"PATH",
	"PI_NO_LOCAL_LLM",
	"PWD",
	"TEMP",
	"TMP",
	"TMPDIR",
	"TZ",
	"USERPROFILE",
	"XDG_CACHE_HOME",
	"XDG_CONFIG_HOME",
].sort();

// The fake command performs no network operation. It reports names only, never environment values.
test("test.sh isolates credentials, paths, arguments, and exit status", () => {
	const sandbox = mkdtempSync(join(tmpdir(), "pi-test-wrapper-isolation-"));
	const home = join(sandbox, "home");
	const temp = join(sandbox, "tmp");
	const userSentinel = join(home, "user-sentinel");
	const homeLink = join(sandbox, "home-target");
	const tempLink = join(sandbox, "temp-target");
	const caFile = join(sandbox, "synthetic-ca.pem");
	mkdirSync(home);
	mkdirSync(temp);
	writeFileSync(userSentinel, "preserve");
	writeFileSync(caFile, "synthetic certificate data");

	const fakeCommand = `
import { symlinkSync } from "node:fs";
symlinkSync(process.env.HOME, ${JSON.stringify(homeLink)});
symlinkSync(process.env.TMPDIR, ${JSON.stringify(tempLink)});
console.log(JSON.stringify({ args: process.argv.slice(1), names: Object.keys(process.env).sort() }));
process.exit(${exitCode});
`;
	const args = ["--input-type=module", "--eval", fakeCommand, "argument with spaces", "unicode-✓"];
	const result = spawnSync(wrapper, [process.execPath, ...args], {
		cwd: repoRoot,
		encoding: "utf8",
		env: {
			PATH: `${bashDirectory}:/usr/bin:/bin`,
			PWD: repoRoot,
			HOME: home,
			TMPDIR: temp,
			TMP: temp,
			TEMP: temp,
			NODE_EXTRA_CA_CERTS: caFile,
			GITHUB_TOKEN: "synthetic-github-token",
			SONAR_TOKEN: "synthetic-sonar-token",
			AWS_SECRET_ACCESS_KEY: "synthetic-aws-secret",
			ANTHROPIC_API_KEY: "synthetic-anthropic-key",
			QWEN_TOKEN_PLAN_TEAM_API_KEY: "synthetic-qwen-team",
			QWEN_TOKEN_PLAN_TEAM_CN_API_KEY: "synthetic-qwen-team-cn",
			QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY: "synthetic-qwen-individual",
			QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY: "synthetic-qwen-individual-cn",
			LLAMA_API_KEY: "synthetic-llama",
			CUSTOM_SENTINEL: "synthetic-custom",
		},
	});

	try {
		assert.equal(result.error, undefined);
		assert.equal(result.status, exitCode, `${result.stdout}\n${result.stderr}`);
		const outputLine = result.stdout.split("\n").find((line) => line.startsWith("{"));
		assert.ok(outputLine, result.stdout);
		const report = JSON.parse(outputLine) as { args: string[]; names: string[] };

		assert.deepEqual(report.args, ["argument with spaces", "unicode-✓"]);
		assert.deepEqual(report.names, testEnvNames);
		for (const name of [
			"GITHUB_TOKEN",
			"SONAR_TOKEN",
			"AWS_SECRET_ACCESS_KEY",
			"ANTHROPIC_API_KEY",
			"QWEN_TOKEN_PLAN_TEAM_API_KEY",
			"QWEN_TOKEN_PLAN_TEAM_CN_API_KEY",
			"QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY",
			"QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY",
			"LLAMA_API_KEY",
			"CUSTOM_SENTINEL",
		])
			assert.equal(report.names.includes(name), false, name);

		const isolatedHome = readlinkSync(homeLink);
		const isolatedTemp = readlinkSync(tempLink);
		const isolatedRoot = dirname(isolatedHome);
		assert.match(isolatedRoot, new RegExp(`^${temp.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")}\\/pi-test\\.[^/]+$`));
		assert.equal(isolatedTemp, join(isolatedRoot, "tmp"));
		assert.equal(existsSync(isolatedRoot), false);
		assert.equal(existsSync(userSentinel), true);
		assert.equal(readFileSync(userSentinel, "utf8"), "preserve");
	} finally {
		rmSync(sandbox, { recursive: true, force: true });
	}
});
