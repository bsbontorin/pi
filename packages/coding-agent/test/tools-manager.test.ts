import type * as ChildProcess from "node:child_process";
import type * as Fs from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ensureTool, getToolPath, type ToolStatus } from "../src/utils/tools-manager.ts";

const mocks = vi.hoisted(() => ({
	exists: vi.fn<(path: Fs.PathLike) => boolean>(),
	spawn: vi.fn(),
}));
vi.mock("node:fs", async (importOriginal) => ({ ...(await importOriginal<typeof Fs>()), existsSync: mocks.exists }));
vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof ChildProcess>()),
	spawnSync: mocks.spawn,
}));

beforeEach(() => {
	mocks.exists.mockReset().mockReturnValue(false);
	mocks.spawn.mockReset().mockReturnValue({ error: new Error("not found") });
});

describe("Alpine tool discovery", () => {
	it("reports the Alpine package when a tool is absent", async () => {
		const statuses: ToolStatus[] = [];
		await expect(ensureTool("rg", (status) => statuses.push(status))).resolves.toBeUndefined();
		expect(statuses).toEqual([{ type: "warning", message: "rg not found. Install with: apk add ripgrep" }]);
	});

	it("uses an installed system command", async () => {
		mocks.spawn.mockReturnValue({ status: 0 });
		expect(getToolPath("fd")).toBe("fd");
		await expect(ensureTool("fd")).resolves.toBe("fd");
	});

	it("falls back to the alternate fd executable", () => {
		mocks.spawn.mockReturnValueOnce({ error: new Error("not found") }).mockReturnValueOnce({ status: 0 });
		expect(getToolPath("fd")).toBe("fdfind");
	});
});
