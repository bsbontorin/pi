// Runs `npm audit --omit=dev` and fails on advisories at or above the audit
// level, except for advisories that were reviewed and accepted below. Every
// accepted advisory must name the affected package and explain why it does not
// apply. Remove an entry once a fixed version is installed; the script warns
// about entries that no longer match.

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

type AuditSeverity = "info" | "low" | "moderate" | "high" | "critical";

type Advisory = {
	source: number;
	name: string;
	severity: AuditSeverity;
	title: string;
	range: string;
	url?: string;
};

type Vulnerability = {
	via: Array<string | Advisory>;
};

type AuditError = {
	summary?: string;
	[key: string]: unknown;
};

export type AuditReport = {
	vulnerabilities?: Record<string, Vulnerability>;
	error?: AuditError;
};

export type AcceptedAdvisory = {
	package: string;
	reason: string;
};

export type AcceptedAdvisories = Record<string, AcceptedAdvisory>;

export type AuditEvaluation = {
	accepted: Array<{ id: string; advisory: AcceptedAdvisory }>;
	staleAccepted: string[];
	failures: Advisory[];
};

const auditLevel: AuditSeverity = "moderate";
const severities: AuditSeverity[] = ["info", "low", "moderate", "high", "critical"];
const acceptedAdvisories: AcceptedAdvisories = {};

function isAuditSeverity(value: string): value is AuditSeverity {
	return severities.includes(value as AuditSeverity);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAdvisory(value: unknown): Advisory {
	if (!isRecord(value)) throw new Error("npm audit report contains a malformed advisory");
	if (
		typeof value.source !== "number" ||
		typeof value.name !== "string" ||
		typeof value.severity !== "string" ||
		!isAuditSeverity(value.severity) ||
		typeof value.title !== "string" ||
		typeof value.range !== "string" ||
		(value.url !== undefined && typeof value.url !== "string")
	) {
		if (typeof value.severity === "string" && !isAuditSeverity(value.severity)) {
			throw new Error(`npm audit report contains unknown severity: ${value.severity}`);
		}
		throw new Error("npm audit report contains a malformed advisory");
	}
	return {
		source: value.source,
		name: value.name,
		severity: value.severity,
		title: value.title,
		range: value.range,
		...(value.url === undefined ? {} : { url: value.url }),
	};
}

function parseVulnerability(value: unknown): Vulnerability {
	if (!isRecord(value) || !Array.isArray(value.via)) {
		throw new Error("npm audit report contains a malformed vulnerability");
	}
	const via = value.via.map((entry) => (typeof entry === "string" ? entry : parseAdvisory(entry)));
	return { via };
}

function parseAuditError(value: unknown): AuditError {
	if (!isRecord(value)) throw new Error("npm audit report contains a malformed error");
	if (value.summary !== undefined && typeof value.summary !== "string") {
		throw new Error("npm audit report contains a malformed error");
	}
	return value as AuditError;
}

export class AuditReportParseError extends Error {
	readonly stderr: string;
	readonly stdout: string;

	constructor(message: string, stderr: string, stdout: string) {
		super(message);
		this.name = "AuditReportParseError";
		this.stderr = stderr;
		this.stdout = stdout;
	}
}

export function parseAuditReport(stdout: string, stderr: string): AuditReport {
	let parsed: unknown;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		throw new AuditReportParseError("npm audit did not produce a JSON report.", stderr, stdout);
	}

	try {
		if (!isRecord(parsed)) throw new Error("npm audit report must be an object.");
		const vulnerabilities = parsed.vulnerabilities;
		if (vulnerabilities !== undefined && !isRecord(vulnerabilities)) {
			throw new Error("npm audit report contains malformed vulnerabilities.");
		}
		const parsedVulnerabilities: Record<string, Vulnerability> | undefined = vulnerabilities
			? Object.fromEntries(Object.entries(vulnerabilities).map(([name, value]) => [name, parseVulnerability(value)]))
			: undefined;
		const error = parsed.error === undefined ? undefined : parseAuditError(parsed.error);
		return { vulnerabilities: parsedVulnerabilities, error };
	} catch (error) {
		const message = error instanceof Error ? error.message : "npm audit report is malformed.";
		throw new AuditReportParseError(message, stderr, stdout);
	}
}

export function evaluateAuditReport(
	report: AuditReport,
	accepted: AcceptedAdvisories = acceptedAdvisories,
): AuditEvaluation {
	const minimumSeverity = severities.indexOf(auditLevel);
	const seenAccepted = new Set<string>();
	const failures = new Map<string, Advisory>();

	for (const vulnerability of Object.values(report.vulnerabilities ?? {})) {
		for (const via of vulnerability.via) {
			// String entries point at another vulnerable package, which is reported on its own.
			if (typeof via === "string") continue;
			const id = via.url?.split("/").pop() ?? String(via.source);
			const acceptedAdvisory = accepted[id];
			if (acceptedAdvisory && acceptedAdvisory.package === via.name) {
				seenAccepted.add(id);
				continue;
			}
			if (severities.indexOf(via.severity) >= minimumSeverity) {
				failures.set(`${id}:${via.name}`, via);
			}
		}
	}

	return {
		accepted: [...seenAccepted].map((id) => ({ id, advisory: accepted[id] })),
		staleAccepted: Object.keys(accepted).filter((id) => !seenAccepted.has(id)),
		failures: [...failures.values()],
	};
}

function run(): void {
	const result = spawnSync("npm", ["audit", "--omit=dev", "--json"], {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	if (result.error) throw result.error;

	let report: AuditReport;
	try {
		report = parseAuditReport(result.stdout, result.stderr);
	} catch (error) {
		if (error instanceof AuditReportParseError) {
			process.stderr.write(error.stderr);
			process.stderr.write(error.stdout);
			console.error(error.message);
			process.exit(1);
		}
		throw error;
	}

	if (report.error) {
		console.error(`npm audit failed: ${report.error.summary ?? JSON.stringify(report.error)}`);
		process.exit(1);
	}

	const evaluation = evaluateAuditReport(report);
	for (const { id, advisory } of evaluation.accepted) {
		console.log(`Accepted ${id} (${advisory.package}): ${advisory.reason}`);
	}
	for (const id of evaluation.staleAccepted) {
		console.log(`::warning::Accepted advisory ${id} no longer matches; remove it from scripts/npm-audit.ts.`);
	}
	if (evaluation.failures.length > 0) {
		console.error(`\nFound ${evaluation.failures.length} unaccepted advisories at or above ${auditLevel}:`);
		for (const advisory of evaluation.failures) {
			console.error(`- ${advisory.name} ${advisory.range} [${advisory.severity}] ${advisory.title} ${advisory.url}`);
		}
		process.exit(1);
	}

	console.log(`No unaccepted advisories at or above ${auditLevel}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run();
