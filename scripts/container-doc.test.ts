import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const sentry: string = readFileSync(new URL("../sentry", import.meta.url), "utf8");
const docs: string = readFileSync(
	new URL("../packages/coding-agent/docs/containerization.md", import.meta.url),
	"utf8",
);
const requiredCommands: readonly string[] = [
	"--platform linux/amd64",
	"npm ci --ignore-scripts",
	"npm run build",
	"dist/bundle/cli.js",
];

test("container instructions use the Alpine CI image and checkout build", () => {
	const image = sentry.match(/node:[\w.-]+-alpine[\w.-]+@sha256:[0-9a-f]{64}/)?.[0];
	assert.ok(image, "sentry must pin its Alpine image");
	assert.ok(docs.includes(image), "container instructions must use the same image");
	for (const command of requiredCommands) {
		assert.ok(docs.includes(command), `missing ${command}`);
	}
	assert.doesNotMatch(docs, /bookworm|apt-get|npm install -g/);
});
