import { afterEach, describe, expect, it, vi } from "vitest";
import { killProcessTree, killTrackedDetachedChildren, trackDetachedChildPid } from "../src/utils/shell.ts";

describe("Linux process cleanup", () => {
	afterEach(() => vi.restoreAllMocks());

	it("kills the process group", () => {
		const kill = vi.spyOn(process, "kill").mockReturnValue(true);
		killProcessTree(1234);
		expect(kill.mock.calls).toEqual([[-1234, "SIGKILL"]]);
	});

	it("falls back to the process when group termination fails", () => {
		const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
			if (pid < 0) throw new Error("group kill failed");
			return true;
		});
		killProcessTree(1234);
		expect(kill.mock.calls).toEqual([
			[-1234, "SIGKILL"],
			[1234, "SIGKILL"],
		]);
	});

	it("tolerates a process that already exited", () => {
		vi.spyOn(process, "kill").mockImplementation(() => {
			throw new Error("process no longer exists");
		});
		expect(() => killProcessTree(1234)).not.toThrow();
	});

	it("terminates tracked detached process groups", () => {
		const kill = vi.spyOn(process, "kill").mockReturnValue(true);
		trackDetachedChildPid(1234);
		killTrackedDetachedChildren();
		expect(kill.mock.calls).toEqual([[-1234, "SIGKILL"]]);
	});
});
