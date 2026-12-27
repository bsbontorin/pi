import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("./check-test-permissions.ts", import.meta.url));

test("permission preflight fails when the filesystem bypasses a test restriction", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-permission-check-test-"));
	const file = join(dir, "file");
	const denied = (operation: () => void): boolean => {
		try {
			operation();
			return false;
		} catch (error: unknown) {
			assert.ok(error instanceof Error && "code" in error);
			assert.equal(error.code, "EACCES");
			return true;
		}
	};

	try {
		writeFileSync(file, "test");
		chmodSync(file, 0o444);
		const writeDenied = denied(() => writeFileSync(file, "unexpected"));
		chmodSync(file, 0o222);
		const readDenied = denied(() => readFileSync(file));
		chmodSync(dir, 0o000);
		const listDenied = denied(() => readdirSync(dir));

		const result = spawnSync(process.execPath, [checker], { encoding: "utf8" });
		assert.equal(result.status, writeDenied && readDenied && listDenied ? 0 : 1, result.stderr);
		if (result.status !== 0) assert.match(result.stderr, /Filesystem permissions do not deny/);
	} finally {
		chmodSync(dir, 0o700);
		rmSync(dir, { recursive: true, force: true });
	}
});
