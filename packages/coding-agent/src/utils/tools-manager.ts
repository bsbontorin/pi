import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { getBinDir } from "../config.ts";

const commands = { fd: ["fd", "fdfind"], rg: ["rg"] } as const;

/** Find an installed tool in the agent's bin directory or on PATH. */
export function getToolPath(tool: "fd" | "rg"): string | null {
	const localPath = join(getBinDir(), tool);
	if (existsSync(localPath)) return localPath;
	for (const command of commands[tool]) {
		const result = spawnSync(command, ["--version"], { stdio: "pipe" });
		if (!result.error) return command;
	}
	return null;
}

export interface ToolStatus {
	type: "info" | "warning";
	message: string;
}

/** Use Alpine's package manager rather than downloading executables from releases. */
export async function ensureTool(
	tool: "fd" | "rg",
	onStatus?: (status: ToolStatus) => void,
): Promise<string | undefined> {
	const path = getToolPath(tool);
	if (path) return path;
	const packageName = tool === "rg" ? "ripgrep" : "fd";
	onStatus?.({ type: "warning", message: `${tool} not found. Install with: apk add ${packageName}` });
	return undefined;
}
