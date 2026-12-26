import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("./check-ts-relative-imports.ts", import.meta.url));

test("reports actual relative JavaScript imports in tracked and untracked TypeScript files", () => {
	const root = mkdtempSync(join(tmpdir(), "pi import check "));
	try {
		execFileSync("git", ["init", "-q"], { cwd: root });
		mkdirSync(join(root, "path with spaces"));
		writeFileSync(join(root, ".gitignore"), "ignored.ts\n");
		writeFileSync(join(root, "ignored.ts"), 'import "./ignored.js";\n');
		writeFileSync(join(root, "types.d.ts"), 'import "./declaration.js";\n');
		writeFileSync(join(root, "tracked.ts"), 'import "./one.js";\nexport * from "../two.js?raw";\n');
		execFileSync("git", ["add", "tracked.ts", "types.d.ts"], { cwd: root });
		writeFileSync(
			join(root, "path with spaces", "untracked.ts"),
			'import("./three.js#hash");\ntype T = import("../four.js").T;\n',
		);
		writeFileSync(
			join(root, "safe.ts"),
			'// import "./comment.js"\nconst value = "./string.js";\nimport "package/name.js";\nimport "./valid.ts";\n',
		);
		const result = spawnSync(process.execPath, [checker], { cwd: root, encoding: "utf8" });
		assert.equal(result.status, 1, result.stderr);
		for (const expected of [
			"tracked.ts:1:",
			"tracked.ts:2:",
			"path with spaces/untracked.ts:1:",
			"path with spaces/untracked.ts:2:",
		]) {
			assert.ok(result.stderr.includes(expected), result.stderr);
		}
		assert.doesNotMatch(result.stderr, /ignored\.ts:|types\.d\.ts:|comment\.js|safe\.ts:/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("succeeds when candidates contain no forbidden import", () => {
	const root = mkdtempSync(join(tmpdir(), "pi import check "));
	try {
		execFileSync("git", ["init", "-q"], { cwd: root });
		writeFileSync(join(root, "safe.ts"), 'const value = "./not-an-import.js";\n');
		const result = spawnSync(process.execPath, [checker], { cwd: root, encoding: "utf8" });
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stderr, "");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
