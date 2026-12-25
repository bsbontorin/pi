import { afterEach, describe, expect, it, vi } from "vitest";
import { type Baseline, type CheckStatus, evaluate, type ScenarioResult } from "./mcp-conformance/baseline.ts";

const baseline: Baseline = {
	conformance: "pinned-suite",
	modes: { v1: { example: { passing: ["passed"], failing: ["known-failure"] } } },
};

function result(checks: Record<string, CheckStatus>): ScenarioResult {
	return { mode: "v1", scenario: "example", checks: new Map(Object.entries(checks)), messages: new Map() };
}

describe("MCP conformance baseline comparison", () => {
	afterEach(() => vi.restoreAllMocks());

	it.each(["passed", "known-failure"])("rejects a missing baselined check: %s", (missing) => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const checks: Record<string, CheckStatus> = { passed: "pass", "known-failure": "fail" };
		delete checks[missing];
		expect(evaluate([result(checks)], baseline)).toBe(false);
		expect(log).toHaveBeenCalledWith(expect.stringContaining(`${missing} was not reported`));
	});

	it("accepts known failures and new passing checks", () => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		expect(evaluate([result({ passed: "pass", "known-failure": "fail", newCheck: "pass" })], baseline)).toBe(true);
	});

	it("reports a known failure that is now fixed", () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		expect(evaluate([result({ passed: "pass", "known-failure": "pass" })], baseline)).toBe(true);
		expect(log).toHaveBeenCalledWith(expect.stringContaining("v1 example: known-failure"));
	});

	it.each(["passed", "newCheck"])("rejects a failing check not allowed by the baseline: %s", (id) => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const checks: Record<string, CheckStatus> = { passed: "pass", "known-failure": "fail", [id]: "fail" };
		expect(evaluate([result(checks)], baseline)).toBe(false);
		expect(log).toHaveBeenCalledWith(expect.stringContaining(`${id} fails`));
	});

	it("rejects a missing baselined scenario", () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		expect(evaluate([], baseline)).toBe(false);
		expect(log).toHaveBeenCalledWith(expect.stringContaining("v1 example: scenario did not run"));
	});
});
