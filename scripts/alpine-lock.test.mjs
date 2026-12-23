import assert from "node:assert/strict";
import { test } from "node:test";
import { pruneAlpineLock, pruneExtraneousLock } from "./alpine-lock.mjs";

test("removes extraneous lock entries without removing required packages", () => {
	const lock = {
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
	const lock = {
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
