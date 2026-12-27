import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

function fixture(): string {
	const root = mkdtempSync(join(tmpdir(), "pi-test-all-"));
	for (const dir of ["scripts", "packages/tui/test", "node_modules/vitest/dist"]) {
		mkdirSync(join(root, dir), { recursive: true });
	}
	copyFileSync(new URL("./test-all.ts", import.meta.url), join(root, "scripts/test-all.ts"));
	const suite = (name: string) => `
import { test } from 'node:test';
import { writeFileSync } from 'node:fs';
test('${name}', () => {
  writeFileSync(process.env.FIXTURE_ROOT + '/${name}.started', '');
  console.log('${name} output');
  if (process.env.FAIL_SUITE === '${name}') throw new Error('${name} failure');
});
`;
	writeFileSync(join(root, "scripts/fixture.test.ts"), suite("scripts"));
	writeFileSync(join(root, "packages/tui/test/fixture.test.ts"), suite("tui"));
	writeFileSync(
		join(root, "node_modules/vitest/dist/cli.js"),
		`
const { existsSync } = require('node:fs');
const { join } = require('node:path');
console.log('vitest args ' + JSON.stringify(process.argv.slice(2)));
const deadline = Date.now() + 5000;
const timer = setInterval(() => {
  if (existsSync(join(process.env.FIXTURE_ROOT, 'scripts.started')) && existsSync(join(process.env.FIXTURE_ROOT, 'tui.started'))) {
    clearInterval(timer);
    console.log('vitest completed');
    if (process.env.SIGNAL_VITEST) process.kill(process.pid, 'SIGTERM');
    else process.exit(Number(process.env.VITEST_EXIT || 0));
  } else if (Date.now() > deadline) {
    console.error('suites did not start in parallel');
    process.exit(2);
  }
}, 10);
`,
	);
	return root;
}

function run(root: string, extra: Record<string, string> = {}) {
	const env: NodeJS.ProcessEnv = { ...process.env, FIXTURE_ROOT: root, ...extra };
	delete env.NODE_TEST_CONTEXT;
	return spawnSync(process.execPath, [join(root, "scripts/test-all.ts"), "--filter", "some value"], {
		cwd: root,
		encoding: "utf8",
		env,
		timeout: 15000,
	});
}

test("runs all suites in parallel, forwards arguments, and prints buffered output after vitest", (t) => {
	const root = fixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const result = run(root);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /vitest args \["--run","--filter","some value"\]/);
	const vitest = result.stdout.indexOf("vitest completed");
	const scripts = result.stdout.indexOf("scripts (node:test): passed");
	const tui = result.stdout.indexOf("pi-tui (node:test): passed");
	assert.ok(vitest >= 0 && vitest < scripts && scripts < tui, result.stdout);
	assert.match(result.stdout, /scripts output/);
	assert.match(result.stdout.slice(tui), /\./);
});

test("reports a failed node suite and still prints both suites", (t) => {
	const root = fixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const scripts = run(root, { FAIL_SUITE: "scripts" });
	assert.equal(scripts.status, 1, scripts.stderr);
	assert.match(scripts.stdout, /scripts \(node:test\): FAILED/);
	assert.match(scripts.stdout, /scripts failure/);
	assert.match(scripts.stdout, /pi-tui \(node:test\): passed/);
	const tui = run(root, { FAIL_SUITE: "tui" });
	assert.equal(tui.status, 1, tui.stderr);
	assert.match(tui.stdout, /scripts \(node:test\): passed/);
	assert.match(tui.stdout, /pi-tui \(node:test\): FAILED/);
});

test("preserves the error when a suite cannot be spawned", (t) => {
	const root = fixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	rmSync(join(root, "packages/tui"), { recursive: true });
	const result = run(root);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Unable to start test suite:.*ENOENT/);
	assert.match(result.stdout, /scripts \(node:test\): passed/);
	assert.match(result.stdout, /pi-tui \(node:test\): FAILED/);
});

test("fails when vitest exits unsuccessfully or by signal", (t) => {
	const root = fixture();
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const cases: Record<string, string>[] = [{ VITEST_EXIT: "4" }, { SIGNAL_VITEST: "1" }];
	for (const env of cases) {
		const result = run(root, env);
		assert.equal(result.status, 1, result.stderr);
		assert.match(result.stdout, /scripts \(node:test\): passed/);
		assert.match(result.stdout, /pi-tui \(node:test\): passed/);
	}
});

test("test:scripts runs tracked TypeScript suites and reports TypeScript failures", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-test-scripts-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, "scripts"), { recursive: true });
	copyFileSync(new URL("../package.json", import.meta.url), join(root, "package.json"));
	writeFileSync(join(root, "scripts/passing.test.ts"), "import { test } from 'node:test'; test('passing', () => {});\n");
	writeFileSync(
		join(root, "scripts/failing.test.ts"),
		"import { test } from 'node:test'; test('failing', () => { throw new Error('typescript failure'); });\n",
	);

	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.NODE_TEST_CONTEXT;
	const result = spawnSync("npm", ["run", "test:scripts"], { cwd: root, encoding: "utf8", env });
	const output = `${result.stdout}${result.stderr}`;
	assert.equal(result.status, 1, output);
	assert.match(output, /typescript failure/);

	const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
		scripts: Record<string, string>;
	};
	assert.equal(packageJson.scripts["test:scripts"], "node --test scripts/*.test.ts");

	const repoRoot = join(import.meta.dirname, "..");
	const trackedTs = spawnSync("git", ["ls-files", "scripts/*.test.ts"], {
		cwd: repoRoot,
		encoding: "utf8",
	});
	assert.equal(trackedTs.status, 0, trackedTs.stderr);
	const trackedFiles = trackedTs.stdout.trim().split("\n").filter(Boolean);
	assert.ok(trackedFiles.length > 0);
	for (const file of trackedFiles) assert.match(file, /^scripts\/[^/]+\.test\.ts$/);

	const trackedMjs = spawnSync("git", ["ls-files", "scripts/*.test.mjs"], {
		cwd: repoRoot,
		encoding: "utf8",
	});
	assert.equal(trackedMjs.status, 0, trackedMjs.stderr);
	assert.equal(trackedMjs.stdout.trim(), "");
});
