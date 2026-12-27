import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

interface CodingAgentManifest {
	version: string;
}

const root = fileURLToPath(new URL("..", import.meta.url));
const manifest = JSON.parse(
	readFileSync(new URL("../packages/coding-agent/package.json", import.meta.url), "utf8"),
) as CodingAgentManifest;
const env = { ...process.env, PI_OFFLINE: "1" };

test("built CLI reports the workspace version", () => {
	const output = execFileSync(process.execPath, ["packages/coding-agent/dist/bundle/cli.js", "--version"], {
		cwd: root,
		env,
		encoding: "utf8",
	});
	assert.equal(output.trim(), manifest.version);
});

test("built coding-agent SDK imports its runtime dependencies", () => {
	const source = `
import { createAgentSession, SessionManager, ModelRuntime } from "@earendil-works/pi-coding-agent";
if (typeof createAgentSession !== "function" || typeof SessionManager.inMemory !== "function" || typeof ModelRuntime.create !== "function") {
  throw new Error("Coding-agent SDK exports are unavailable");
}
`;
	execFileSync(process.execPath, ["--input-type=module", "--eval", source], { cwd: root, env, stdio: "pipe" });
});
