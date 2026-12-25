export type CheckStatus = "pass" | "fail";

export interface ScenarioResult {
	mode: string;
	scenario: string;
	/** Check id to status. Repeated ids pass only when every instance passes. */
	checks: Map<string, CheckStatus>;
	/** Failure messages by check id, for the report. */
	messages: Map<string, string>;
}

export interface Baseline {
	conformance: string;
	modes: Record<string, Record<string, { passing: string[]; failing: string[] }>>;
}

/** Compare all observed and baselined checks, including previously failing checks. */
export function evaluate(results: ScenarioResult[], baseline: Baseline): boolean {
	const regressions: string[] = [];
	const fixed: string[] = [];
	for (const result of results) {
		const expected = baseline.modes[result.mode]?.[result.scenario];
		const label = `${result.mode} ${result.scenario}`;
		for (const [id, status] of result.checks) {
			const message = result.messages.get(id);
			if (status === "fail" && !expected?.failing.includes(id)) {
				regressions.push(`${label}: ${id} fails${message ? `: ${message}` : ""}`);
			}
			if (status === "pass" && expected?.failing.includes(id)) fixed.push(`${label}: ${id}`);
		}
		for (const id of [...(expected?.passing ?? []), ...(expected?.failing ?? [])]) {
			if (!result.checks.has(id)) regressions.push(`${label}: ${id} was not reported`);
		}
	}
	for (const [mode, scenarios] of Object.entries(baseline.modes)) {
		for (const scenario of Object.keys(scenarios)) {
			if (!results.some((result) => result.mode === mode && result.scenario === scenario)) {
				regressions.push(`${mode} ${scenario}: scenario did not run`);
			}
		}
	}
	if (fixed.length > 0) {
		console.log(
			`\nFixed since the baseline (run with --update-baseline):\n${fixed.map((line) => `  ${line}`).join("\n")}`,
		);
	}
	if (regressions.length > 0) {
		console.log(`\nRegressions:\n${regressions.map((line) => `  ${line}`).join("\n")}`);
		return false;
	}
	console.log("\nNo regressions against the baseline.");
	return true;
}
