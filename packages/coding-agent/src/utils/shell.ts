import { accessSync, constants } from "node:fs";
import { delimiter } from "node:path";
import { spawnSync } from "child_process";
import { getBinDir } from "../config.ts";

export interface ShellConfig {
	shell: string;
	args: string[];
	/** How the command reaches the shell: appended to args, written to stdin, or set in SHELL_COMMAND_ENV_VAR. */
	commandTransport?: "argv" | "stdin" | "env";
}

export const SHELL_COMMAND_ENV_VAR = "PI_BASH_COMMAND";

function shellPathExists(path: string): boolean {
	try {
		accessSync(path, constants.F_OK);
		return true;
	} catch {
		return false;
	}
}

/** Resolve the configured shell, then bash on Alpine, falling back to sh. */
export function getShellConfig(customShellPath?: string): ShellConfig {
	if (customShellPath) {
		if (!shellPathExists(customShellPath)) throw new Error(`Custom shell path not found: ${customShellPath}`);
		return { shell: customShellPath, args: ["-c"] };
	}
	if (shellPathExists("/bin/bash")) return { shell: "/bin/bash", args: ["-c"] };
	try {
		const result = spawnSync("which", ["bash"], { encoding: "utf-8", timeout: 5000 });
		const shell = result.status === 0 ? result.stdout?.trim().split(/\r?\n/)[0] : undefined;
		if (shell) return { shell, args: ["-c"] };
	} catch {
		// Fall back to sh.
	}
	return { shell: "sh", args: ["-c"] };
}

export function cacheShellConfig(resolve: () => ShellConfig): () => ShellConfig {
	return resolve;
}

export function getShellEnv(): NodeJS.ProcessEnv {
	const binDir = getBinDir();
	const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
	const currentPath = process.env[pathKey] ?? "";
	const pathEntries = currentPath.split(delimiter).filter(Boolean);
	const updatedPath = pathEntries.includes(binDir)
		? currentPath
		: [binDir, currentPath].filter(Boolean).join(delimiter);
	return { ...process.env, [pathKey]: updatedPath };
}

/** Remove control characters and Unicode interlinear annotation characters from output. */
export function sanitizeBinaryOutput(str: string): string {
	return str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFF9-\uFFFB]/g, "");
}

const trackedDetachedChildPids = new Set<number>();

export function trackDetachedChildPid(pid: number): void {
	trackedDetachedChildPids.add(pid);
}

export function untrackDetachedChildPid(pid: number): void {
	trackedDetachedChildPids.delete(pid);
}

export function killTrackedDetachedChildren(): void {
	for (const pid of trackedDetachedChildPids) killProcessTree(pid);
	trackedDetachedChildPids.clear();
}

/** Kill the process group, falling back to the process itself. */
export function killProcessTree(pid: number): void {
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// The process has already exited.
		}
	}
}
