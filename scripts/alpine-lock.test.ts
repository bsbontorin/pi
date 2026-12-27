import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pruneAlpineLock, pruneExtraneousLock } from "./alpine-lock.ts";

type Lockfile = Parameters<typeof pruneAlpineLock>[0];
type TestLockEntry = Lockfile["packages"][string] & { cpu?: string[]; version?: string };
type TestLockfile = { packages: Record<string, TestLockEntry> };

test("removes extraneous lock entries without removing required packages", () => {
	const lock: TestLockfile = {
		packages: {
			"": { dependencies: { required: "1.0.0" } },
			"node_modules/required": { version: "1.0.0" },
			"packages/a/node_modules/old": { version: "1.0.0", extraneous: true },
		},
	};
	assert.equal(pruneExtraneousLock(lock), 1);
	assert.ok(lock.packages["node_modules/required"]);
	assert.equal(lock.packages["packages/a/node_modules/old"], undefined);
	assert.equal(pruneExtraneousLock(lock), 0);
});

test("removes only incompatible optional packages and their edges", () => {
	const lock: TestLockfile = {
		packages: {
			"": { dependencies: { tool: "1.0.0" } },
			"node_modules/tool": {
				optionalDependencies: {
					"tool-linux-musl": "1.0.0",
					"tool-linux-gnu": "1.0.0",
					"tool-other": "1.0.0",
					"@biomejs/cli-linux-x64": "1.0.0",
				},
			},
			"node_modules/tool-linux-musl": { optional: true, os: ["linux"], libc: ["musl"] },
			"node_modules/tool-linux-gnu": { optional: true, os: ["linux"], libc: ["glibc"] },
			"node_modules/tool-other": { optional: true, os: ["!linux"] },
			"node_modules/@biomejs/cli-linux-x64": { optional: true, os: ["linux"] },
		},
	};
	assert.equal(pruneAlpineLock(lock), 3);
	assert.deepEqual(lock.packages["node_modules/tool"].optionalDependencies, { "tool-linux-musl": "1.0.0" });
	assert.ok(lock.packages["node_modules/tool-linux-musl"]);
	assert.equal(pruneAlpineLock(lock), 0);
});

test("retains Linux musl packages for both architectures and wasm regardless of CPU metadata", () => {
	const lock: TestLockfile = {
		packages: {
			"node_modules/linux-x64": { optional: true, os: ["linux"], libc: ["musl"], cpu: ["x64"] },
			"node_modules/linux-arm64": { optional: true, os: ["linux"], libc: ["musl"], cpu: ["arm64"] },
			"node_modules/wasm": { optional: true, cpu: ["wasm32"] },
			"node_modules/not-musl": { optional: true, libc: ["!musl"] },
		},
	};
	assert.equal(pruneAlpineLock(lock), 1);
	assert.ok(lock.packages["node_modules/linux-x64"]);
	assert.ok(lock.packages["node_modules/linux-arm64"]);
	assert.ok(lock.packages["node_modules/wasm"]);
	assert.equal(lock.packages["node_modules/not-musl"], undefined);
});

test("CLI checks and writes only a safe Alpine lock", () => {
	const root = mkdtempSync(join(tmpdir(), "alpine-lock-"));
	try {
		mkdirSync(join(root, "scripts"));
		cpSync(new URL("./alpine-lock.ts", import.meta.url), join(root, "scripts", "alpine-lock.ts"));
		const file = join(root, "package-lock.json");
		const run = (...args: string[]) =>
			spawnSync(process.execPath, [join(root, "scripts", "alpine-lock.ts"), ...args], { encoding: "utf8" });
		const lock: TestLockfile = {
			packages: {
				"": { optionalDependencies: { bad: "1" } },
				"node_modules/bad": { optional: true, os: ["!linux"] },
			},
		};
		writeFileSync(file, `${JSON.stringify(lock, null, 2)}\n`);
		assert.equal(run("--check").status, 1);
		assert.equal(run("--write").status, 0);
		assert.equal(run("--check").status, 0);
		assert.equal(run("--other").status, 2);
		assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).packages[""].optionalDependencies, {});
		const invalid = `${JSON.stringify({ packages: { "node_modules/bad": { os: ["!linux"] } } }, null, 2)}\n`;
		writeFileSync(file, invalid);
		assert.notEqual(run("--write").status, 0);
		assert.equal(readFileSync(file, "utf8"), invalid);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("refuses incompatible required packages or required dependency edges", () => {
	assert.throws(() => pruneAlpineLock({ packages: { "node_modules/a": { os: ["!linux"] } } }), /Non-optional/);
	assert.throws(
		() =>
			pruneAlpineLock({
				packages: {
					"node_modules/a": { dependencies: { b: "1.0.0" } },
					"node_modules/b": { optional: true, os: ["!linux"] },
				},
			}),
		/requires incompatible/,
	);
	assert.throws(
		() =>
			pruneAlpineLock({
				packages: {
					"node_modules/b": { optional: true, os: ["!linux"] },
					"node_modules/a/node_modules/b": { optional: true, os: ["linux"] },
				},
			}),
		/a compatible copy remains/,
	);
});
