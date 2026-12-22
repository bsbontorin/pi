import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { runMigrations } from "../src/migrations.ts";

const directories: string[] = [];

afterEach(() => {
	vi.unstubAllEnvs();
	for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

it("leaves legacy tool binaries untouched and warns about the obsolete directory", () => {
	const agentDir = mkdtempSync(join(tmpdir(), "pi-migrations-"));
	directories.push(agentDir);
	vi.stubEnv(ENV_AGENT_DIR, agentDir);
	const toolsDir = join(agentDir, "tools");
	mkdirSync(toolsDir);
	writeFileSync(join(toolsDir, "fd"), "legacy executable");

	const result = runMigrations(agentDir);

	expect(readFileSync(join(toolsDir, "fd"), "utf8")).toBe("legacy executable");
	expect(existsSync(join(agentDir, "bin", "fd"))).toBe(false);
	expect(result.deprecationWarnings).toContain(
		"Global tools/ directory contains deprecated files. Move custom tools to extensions and install fd/rg with apk.",
	);
});
