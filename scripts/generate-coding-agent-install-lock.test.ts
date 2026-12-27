import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

type LockPackage = {
	name?: string;
	version?: string;
	dependencies?: Record<string, string>;
	resolved?: string;
	integrity?: string;
	hasInstallScript?: boolean;
};
type RootLock = {
	lockfileVersion: 3;
	packages: Record<string, LockPackage>;
};

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const script = join(scriptDir, "generate-coding-agent-install-lock.ts");

function runScript(scriptPath: string, cwd: string, ...args: string[]) {
	return spawnSync(process.execPath, [scriptPath, ...args], {
		cwd,
		encoding: "utf8",
	});
}

function validLock(overrides: Record<string, LockPackage> = {}): RootLock {
	return {
		lockfileVersion: 3,
		packages: {
			"packages/coding-agent": {
				name: "@earendil-works/pi-coding-agent",
				version: "1.0.0",
				dependencies: {
					dep: "1.0.0",
					protobufjs: "7.6.6",
				},
			},
			"node_modules/dep": {
				version: "1.0.0",
				resolved: "https://registry.npmjs.org/dep/-/dep-1.0.0.tgz",
				integrity: "sha512-dep",
			},
			"node_modules/protobufjs": {
				version: "7.6.6",
				resolved: "https://registry.npmjs.org/protobufjs/-/protobufjs-7.6.6.tgz",
				integrity: "sha512-protobufjs",
				hasInstallScript: true,
			},
			...overrides,
		},
	};
}

async function createFixture(t: test.TestContext, lock: RootLock): Promise<{ root: string; script: string }> {
	const root = await mkdtemp(join(tmpdir(), "pi-install-lock-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const fixtureScriptDir = join(root, "scripts");
	await mkdir(join(root, "packages/coding-agent/install-lock"), { recursive: true });
	await mkdir(fixtureScriptDir, { recursive: true });
	const fixtureScript = join(fixtureScriptDir, "generate-coding-agent-install-lock.ts");
	await copyFile(script, fixtureScript);
	for (const [lockPath, packageEntry] of Object.entries(lock.packages)) {
		if (!lockPath.startsWith("packages/") || lockPath.includes("/node_modules/") || !packageEntry.name) continue;
		const packageDirectory = join(root, lockPath);
		await mkdir(packageDirectory, { recursive: true });
		await writeFile(
			join(packageDirectory, "package.json"),
			JSON.stringify({
				name: packageEntry.name,
				version: packageEntry.version,
				dependencies: packageEntry.dependencies,
			}),
		);
	}
	await writeFile(join(root, "package-lock.json"), `${JSON.stringify(lock)}\n`);
	return { root, script: fixtureScript };
}

test("checks the current installer lock without changing files", () => {
	const result = runScript(script, repoRoot, "--check");
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /install-lock is up to date/);
});

test("rejects unknown command-line arguments", () => {
	const result = runScript(script, repoRoot, "--unexpected");
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Unknown argument: --unexpected/);
});

test("--check rejects when generated installer files are absent", async (t) => {
	const fixture = await createFixture(t, validLock());
	const result = runScript(fixture.script, fixture.root, "--check");
	assert.equal(result.status, 1);
	assert.match(result.stderr, /install-lock is missing generated files/);
});

test("preserves a transitive internal workspace and nested dependency metadata", async (t) => {
	const fixture = await createFixture(
		t,
		validLock({
			"packages/coding-agent": {
				name: "@earendil-works/pi-coding-agent",
				version: "1.0.0",
				dependencies: {
					"@earendil-works/pi-agent-core": "1.0.0",
					protobufjs: "7.6.6",
				},
			},
			"packages/agent": {
				name: "@earendil-works/pi-agent-core",
				version: "1.0.0",
				dependencies: { nested: "2.0.0" },
			},
			"packages/agent/node_modules/nested": {
				version: "2.0.0",
				resolved: "https://registry.npmjs.org/nested/-/nested-2.0.0.tgz",
				integrity: "sha512-nested",
			},
		}),
	);
	const generated = runScript(fixture.script, fixture.root);
	assert.equal(generated.status, 0, generated.stderr);

	const lockPath = join(fixture.root, "packages/coding-agent/install-lock/package-lock.json");
	const installLock = JSON.parse(await readFile(lockPath, "utf8")) as { packages: Record<string, LockPackage> };
	const nested = installLock.packages["node_modules/@earendil-works/pi-agent-core/node_modules/nested"];
	assert.equal(nested.version, "2.0.0");
	assert.equal(nested.resolved, "https://registry.npmjs.org/nested/-/nested-2.0.0.tgz");
	assert.equal(nested.integrity, "sha512-nested");

	const protobuf = installLock.packages["node_modules/protobufjs"];
	assert.equal(protobuf.resolved, "https://registry.npmjs.org/protobufjs/-/protobufjs-7.6.6.tgz");
	assert.equal(protobuf.integrity, "sha512-protobufjs");
});

test("--check rejects a divergent generated lock in a temporary fixture", async (t) => {
	const fixture = await createFixture(t, validLock());
	const generated = runScript(fixture.script, fixture.root);
	assert.equal(generated.status, 0, generated.stderr);

	const lockPath = join(fixture.root, "packages/coding-agent/install-lock/package-lock.json");
	const divergent = JSON.parse(await readFile(lockPath, "utf8")) as { packages: Record<string, LockPackage> };
	divergent.packages["node_modules/dep"].version = "9.9.9";
	await writeFile(lockPath, `${JSON.stringify(divergent)}\n`);

	const result = runScript(fixture.script, fixture.root, "--check");
	assert.equal(result.status, 1);
	assert.match(result.stderr, /install-lock is out of date/);
});

test("rejects a root dependency mismatch in a generated lock", async (t) => {
	const fixture = await createFixture(t, validLock());
	const generated = runScript(fixture.script, fixture.root);
	assert.equal(generated.status, 0, generated.stderr);

	const lockPath = join(fixture.root, "packages/coding-agent/install-lock/package-lock.json");
	const divergent = JSON.parse(await readFile(lockPath, "utf8")) as { packages: Record<string, LockPackage> };
	divergent.packages[""].dependencies = { "@earendil-works/pi-coding-agent": "9.9.9" };
	await writeFile(lockPath, `${JSON.stringify(divergent)}\n`);

	const result = runScript(fixture.script, fixture.root, "--check");
	assert.equal(result.status, 1);
	assert.match(result.stderr, /install-lock is out of date/);
});

test("fails when a dependency is absent from the temporary source lock", async (t) => {
	const fixture = await createFixture(
		t,
		validLock({
			"packages/coding-agent": {
				name: "@earendil-works/pi-coding-agent",
				version: "1.0.0",
				dependencies: { missing: "1.0.0", protobufjs: "7.6.6" },
			},
		}),
	);

	const result = runScript(fixture.script, fixture.root);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Cannot resolve missing from packages\/coding-agent/);
});
