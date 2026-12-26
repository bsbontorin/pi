import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const documentationPaths = [
	"packages/coding-agent/docs/extensions.md",
	"packages/coding-agent/docs/tui.md",
	"packages/coding-agent/examples/extensions/README.md",
] as const;

test("overlay documentation uses the maintained example and automated tests", () => {
	assert.equal(existsSync("packages/coding-agent/examples/extensions/overlay-qa-tests.ts"), false);
	assert.equal(existsSync("packages/coding-agent/examples/extensions/overlay-test.ts"), true);
	for (const path of documentationPaths) {
		assert.doesNotMatch(readFileSync(path, "utf8"), /overlay-qa-tests\.ts/);
	}
});
