import { mkdtempSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createLocalBashOperations } from "../src/core/tools/bash.ts";

let dir: string | undefined;
afterEach(() => {
	if (dir) rmSync(dir, { recursive: true, force: true });
	dir = undefined;
});

it("resolves the configured shell for each command", async () => {
	dir = mkdtempSync(join(tmpdir(), "pi-shell-resolution-"));
	const shell = join(dir, "sh");
	symlinkSync("/bin/sh", shell);
	const operations = createLocalBashOperations({ shellPath: shell });
	const options = { onData: () => {} };

	await expect(operations.exec("exit 0", dir, options)).resolves.toEqual({ exitCode: 0 });
	unlinkSync(shell);
	await expect(operations.exec("exit 0", dir, options)).rejects.toThrow(`Custom shell path not found: ${shell}`);
});
