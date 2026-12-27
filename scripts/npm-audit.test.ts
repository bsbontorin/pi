import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { type AcceptedAdvisories, evaluateAuditReport, parseAuditReport } from "./npm-audit.ts";

const script = fileURLToPath(new URL("./npm-audit.ts", import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/npm-audit/${name}`, import.meta.url));

async function runFixture(t: TestContext, name: string, npmStatus = 0) {
	const root = await mkdtemp(join(tmpdir(), "pi-npm-audit-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const bin = join(root, "bin");
	await mkdir(bin);
	const npm = join(bin, "npm");
	await writeFile(npm, '#!/bin/sh\ncat "$AUDIT_FIXTURE"\nexit "$AUDIT_STATUS"\n');
	await chmod(npm, 0o755);
	return spawnSync(process.execPath, [script], {
		cwd: root,
		encoding: "utf8",
		env: {
			...process.env,
			AUDIT_FIXTURE: fixture(name),
			AUDIT_STATUS: String(npmStatus),
			PATH: `${bin}:${process.env.PATH ?? ""}`,
		},
	});
}

test("accepts a clean npm audit report with exit code zero", async (t) => {
	const result = await runFixture(t, "clean.json");
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /No unaccepted advisories/);
});

test("does not require npm audit to exit zero when JSON is valid and clean", async (t) => {
	const result = await runFixture(t, "clean.json", 17);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /No unaccepted advisories/);
});

test("rejects an unaccepted moderate advisory with exit code one", async (t) => {
	const result = await runFixture(t, "advisory.json");
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Found 1 unaccepted advisories/);
	assert.match(result.stderr, /demo-package/);
});

test("rejects high and critical advisories", async (t) => {
	const high = await runFixture(t, "high.json");
	assert.equal(high.status, 1);
	assert.match(high.stderr, /high-package/);
	assert.match(high.stderr, /\[high\]/);

	const critical = await runFixture(t, "critical.json");
	assert.equal(critical.status, 1);
	assert.match(critical.stderr, /critical-package/);
	assert.match(critical.stderr, /\[critical\]/);
});

test("rejects unknown severities instead of treating them as below the threshold", async (t) => {
	const result = await runFixture(t, "unknown-severity.json");
	assert.equal(result.status, 1);
	assert.match(result.stderr, /npm audit report contains unknown severity: urgent/);
});

test("accepts a reviewed advisory only when both id and package match", async () => {
	const report = parseAuditReport(await readFile(fixture("advisory.json"), "utf8"), "");
	const accepted: AcceptedAdvisories = {
		"GHSA-demo-0000-0000-0000": {
			package: "demo-package",
			reason: "The affected dependency path is not used by the Alpine runtime.",
		},
	};
	const evaluation = evaluateAuditReport(report, accepted);
	assert.deepEqual(evaluation.failures, []);
	assert.deepEqual(evaluation.staleAccepted, []);
	assert.deepEqual(
		evaluation.accepted.map(({ id }) => id),
		["GHSA-demo-0000-0000-0000"],
	);

	const wrongPackage = evaluateAuditReport(report, {
		...accepted,
		"GHSA-demo-0000-0000-0000": { ...accepted["GHSA-demo-0000-0000-0000"], package: "other-package" },
	});
	assert.equal(wrongPackage.failures.length, 1);

	const wrongId = evaluateAuditReport(report, {
		"GHSA-other-0000-0000-0000": accepted["GHSA-demo-0000-0000-0000"],
	});
	assert.equal(wrongId.failures.length, 1);
});

test("uses advisory source when the URL is absent", async () => {
	const report = parseAuditReport(await readFile(fixture("source-fallback.json"), "utf8"), "");
	const evaluation = evaluateAuditReport(report, {
		"9004": { package: "source-package", reason: "Reviewed source advisory." },
	});
	assert.deepEqual(evaluation.failures, []);
	assert.deepEqual(
		evaluation.accepted.map(({ id }) => id),
		["9004"],
	);
});

test("deduplicates the same advisory across vulnerability entries", async () => {
	const report = parseAuditReport(await readFile(fixture("duplicates.json"), "utf8"), "");
	const evaluation = evaluateAuditReport(report);
	assert.equal(evaluation.failures.length, 1);
	assert.equal(evaluation.failures[0]?.name, "shared-package");
});

test("fails closed for an npm audit error report", async (t) => {
	const result = await runFixture(t, "error.json");
	assert.equal(result.status, 1);
	assert.match(result.stderr, /npm audit failed: audit registry unavailable/);
});

test("fails closed for malformed JSON output", async (t) => {
	const result = await runFixture(t, "malformed.txt");
	assert.equal(result.status, 1);
	assert.match(result.stderr, /npm audit failed before producing JSON/);
	assert.match(result.stderr, /npm audit did not produce a JSON report/);
});

test("fails closed for malformed report shapes", async (t) => {
	for (const [name, message] of [
		["malformed-root.json", /npm audit report must be an object/],
		["malformed-vulnerabilities.json", /npm audit report contains malformed vulnerabilities/],
		["malformed-error.json", /npm audit report contains a malformed error/],
		["malformed.json", /npm audit report contains a malformed advisory/],
	] as const) {
		const result = await runFixture(t, name);
		assert.equal(result.status, 1, name);
		assert.match(result.stderr, message, name);
	}
});

test("warns when an accepted advisory no longer appears", () => {
	const report = parseAuditReport('{"vulnerabilities":{}}', "");
	const evaluation = evaluateAuditReport(report, {
		"GHSA-stale-0000-0000-0000": { package: "demo-package", reason: "Old exception" },
	});
	assert.deepEqual(evaluation.failures, []);
	assert.deepEqual(evaluation.accepted, []);
	assert.deepEqual(evaluation.staleAccepted, ["GHSA-stale-0000-0000-0000"]);
});
