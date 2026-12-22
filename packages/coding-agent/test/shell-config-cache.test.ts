import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { cacheShellConfig, type ShellConfig } from "../src/utils/shell.ts";

let dir: string | undefined;
afterEach(() => {
	if (dir) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

it("looks up the shell on every call on Linux", () => {
	dir = mkdtempSync(join(tmpdir(), "pi-shell-cache-"));
	const shell = join(dir, "shell");
	writeFileSync(shell, "");
	let calls = 0;
	const resolve = cacheShellConfig((): ShellConfig => {
		calls++;
		return { shell, args: ["-c"] };
	});
	resolve();
	resolve();
	expect(calls).toBe(2);
});
