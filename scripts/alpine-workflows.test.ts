import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { TestProjectConfiguration } from "vitest/config";
import { parse } from "yaml";
import { assertGateCorrespondence, assertRequiredGates } from "./sentry-gates.ts";

type Gate = { name: string; uuid: string };
type WorkflowStep = { if?: string; run?: string };
type WorkflowJob = {
	name?: string;
	needs?: unknown;
	if?: string;
	steps?: WorkflowStep[];
	strategy?: { "fail-fast"?: boolean; matrix?: { gate?: Gate[] } };
};
type WorkflowDefinition = { name: string; on: Record<string, unknown>; jobs?: Record<string, WorkflowJob> };
type Workflow = { file: string; definition: WorkflowDefinition };
type VitestProject = { name: string; path: string };
type ObjectConfig = Record<string, unknown>;
type VitestAssertion = { fullName: string; status: string };
type VitestFile = { name: string; assertionResults: VitestAssertion[] };
type VitestJson = {
	success: boolean;
	numTotalTests: number;
	numPassedTests: number;
	numFailedTests: number;
	numPendingTests: number;
	testResults: VitestFile[];
};

const directory = new URL("../.github/workflows/", import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const source = readFileSync(new URL("../sentry", import.meta.url), "utf8");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const workflows: Workflow[] = readdirSync(directory).map((file) => ({
	file,
	definition: parse(readFileSync(join(directory.pathname, file), "utf8")) as WorkflowDefinition,
}));

function workflowWithJob(jobName: string): Workflow {
	const workflow = workflows.find(({ definition }) => definition.jobs?.[jobName]);
	assert.ok(workflow, `missing ${jobName} job`);
	return workflow;
}

const gateWorkflow = workflowWithJob("gate");
const matrix = gateWorkflow.definition.jobs?.gate?.strategy?.matrix?.gate;
assert.ok(matrix, "missing Alpine gate matrix");
const reject = (fn: () => unknown, pattern: RegExp): void => assert.throws(fn, pattern);

const expectedProjects: Readonly<Record<string, string>> = {
	"@earendil-works/pi-agent-core": "packages/agent",
	"@earendil-works/pi-ai": "packages/ai",
	"@earendil-works/pi-codemode": "packages/codemode",
	"@earendil-works/pi-coding-agent": "packages/coding-agent",
	"pi-coding-agent-isolated": "packages/coding-agent",
	"@earendil-works/pi-mcp": "packages/mcp",
	"@earendil-works/pi-schema": "packages/schema",
	"@earendil-works/pi-telemetry": "packages/telemetry",
};

function asObject(value: unknown, description: string): ObjectConfig {
	assert.ok(value !== null && typeof value === "object" && !Array.isArray(value), `${description} must be an object`);
	return value as ObjectConfig;
}

function projectName(value: unknown, description: string): string {
	assert.ok(typeof value === "string" && value.length > 0, `${description} has no project name`);
	return value;
}

function relativeProjectPath(path: string): string {
	return relative(root, path) || ".";
}

async function describeVitestProject(project: TestProjectConfiguration): Promise<VitestProject> {
	if (typeof project === "string") {
		const path = resolve(root, project);
		const loaded = project.endsWith(".ts")
			? asObject((await import(pathToFileURL(path).href)).default, project)
			: asObject(JSON.parse(readFileSync(join(path, "package.json"), "utf8")), `${project} package.json`);
		const config = project.endsWith(".ts") ? asObject(loaded.test, `${project} test configuration`) : loaded;
		return { name: projectName(config.name, project), path: relativeProjectPath(path) };
	}

	const config = asObject(project, "inline Vitest project");
	const path = config.root;
	assert.ok(typeof path === "string", "inline Vitest project has no root");
	return {
		name: projectName(
			asObject(config.test, "inline Vitest project test configuration").name,
			"inline Vitest project",
		),
		path: relativeProjectPath(path),
	};
}

const exportTestNames = [
	"HTML export runtime template selection reports fixed permission evidence and preserves the original EACCES",
	"HTML export runtime template selection emits fixed permission evidence in a GitHub annotation for a real failed test",
	"HTML export runtime template selection preserves identity and cause while sanitizing the display error",
	"HTML export runtime template selection preserves successful copies and non-EACCES failures",
	"HTML export runtime template selection falls back to fixed evidence when filesystem probes fail",
	"HTML export runtime template selection creates independent package fixtures for repeated calls",
	"HTML export runtime template selection builds template.ts in source without consulting a legacy template.js",
	"HTML export runtime template selection reads only dist/template.js for a built package with src and dist present",
	"HTML export runtime template selection supports PI_PACKAGE_DIR pointing to a package containing only dist",
	"HTML export runtime template selection rejects a missing or unsafe built viewer instead of falling back",
] as const;
const permissionTestNames = new Set<string>([exportTestNames[0], exportTestNames[1]]);
type PermissionStatus = "passed" | "skipped";

function canReproduceEacces(): boolean {
	const sandbox = mkdtempSync(join(tmpdir(), "pi-export-eacces-probe-"));
	const source = join(sandbox, "source");
	const denied = join(sandbox, "denied");
	const target = join(denied, "target");
	let deniedCreated = false;
	try {
		writeFileSync(source, "probe");
		mkdirSync(denied);
		deniedCreated = true;
		chmodSync(denied, 0o555);
		try {
			copyFileSync(source, target);
			return false;
		} catch (error) {
			if (error && typeof error === "object" && "code" in error && error.code === "EACCES") return true;
			throw error;
		}
	} finally {
		if (deniedCreated) {
			try {
				chmodSync(denied, 0o755);
			} finally {
				rmSync(sandbox, { recursive: true, force: true });
			}
		} else {
			rmSync(sandbox, { recursive: true, force: true });
		}
	}
}

function assertExportReport(output: VitestJson, permissionStatus: PermissionStatus): VitestAssertion[] {
	assert.equal(output.success, true);
	assert.equal(output.numTotalTests, exportTestNames.length);
	assert.equal(output.numFailedTests, 0);
	assert.equal(
		output.numPassedTests,
		permissionStatus === "passed" ? exportTestNames.length : exportTestNames.length - 2,
	);
	assert.equal(output.numPendingTests, permissionStatus === "passed" ? 0 : 2);
	assert.equal(output.testResults.length, 1);
	const file = output.testResults[0];
	assert.ok(file);
	assert.equal(file.assertionResults.length, exportTestNames.length);
	const expected = exportTestNames.map((fullName) => ({
		fullName,
		status: permissionTestNames.has(fullName) ? permissionStatus : "passed",
	}));
	const actual = file.assertionResults.map(({ fullName, status }) => ({ fullName, status }));
	assert.deepEqual(actual, expected);
	return actual;
}

function syntheticExportReport(statuses: readonly string[]): VitestJson {
	const assertionResults = exportTestNames.map((fullName, index) => ({
		fullName,
		status: statuses[index] ?? "missing",
	}));
	const numPassedTests = assertionResults.filter(({ status }) => status === "passed").length;
	const numPendingTests = assertionResults.filter(({ status }) => status === "skipped").length;
	return {
		success: assertionResults.every(({ status }) => status === "passed" || status === "skipped"),
		numTotalTests: assertionResults.length,
		numPassedTests,
		numFailedTests: assertionResults.length - numPassedTests - numPendingTests,
		numPendingTests,
		testResults: [{ name: "synthetic-export-html-runtime.test.ts", assertionResults }],
	};
}

function projectSelectors(matrix: readonly Gate[]): string[] {
	const selectors: string[] = [];
	for (const gate of matrix) {
		const command = source.match(new RegExp(`^\\s*--${gate.uuid}\\)\\s*(.+) ;;$`, "m"))?.[1];
		if (!command) continue;
		const args = command.trim().split(/\s+/);
		for (let index = 0; index < args.length; index++) {
			if (args[index] !== "--project") continue;
			const selector = args[index + 1];
			assert.ok(selector && !selector.startsWith("-"), `${gate.name} has an invalid Vitest project selector`);
			selectors.push(selector);
		}
	}
	return selectors;
}

function assertProjectGateCoverage(projects: readonly VitestProject[], selectors: readonly string[]): void {
	const expected = new Map(Object.entries(expectedProjects));
	const actual = new Map<string, string>();
	assert.equal(expected.size, 8, "expected Vitest project set must contain eight projects");
	for (const project of projects) {
		assert.ok(project.name.length > 0, "Vitest project has no name");
		assert.equal(actual.has(project.name), false, `duplicate Vitest project: ${project.name}`);
		assert.ok(expected.has(project.name), `unknown Vitest project: ${project.name}`);
		assert.equal(project.path, expected.get(project.name), `Vitest project path differs: ${project.name}`);
		actual.set(project.name, project.path);
	}
	assert.deepEqual(
		[...actual.keys()].sort(),
		[...expected.keys()].sort(),
		"configured Vitest projects differ from the expected project set",
	);

	const selected = new Set<string>();
	for (const selector of selectors) {
		assert.ok(expected.has(selector), `selector does not name a configured Vitest project: ${selector}`);
		assert.equal(selected.has(selector), false, `duplicate Vitest project selector: ${selector}`);
		selected.add(selector);
	}
	assert.deepEqual(
		[...selected].sort(),
		[...actual.keys()].sort(),
		"Alpine project selectors do not cover every configured Vitest project",
	);
}

test("workflows use UUID v4 names and do not schedule or publish releases", () => {
	assert.equal(workflows.length, 4);
	for (const { file, definition } of workflows) {
		assert.ok(file.endsWith(".yml") && uuid.test(file.slice(0, -4)), file);
		assert.equal(definition.name, file.slice(0, -4));
		assert.equal(definition.on.schedule, undefined);
		assert.equal(definition.on.workflow_call, undefined);
		assert.ok(Object.hasOwn(definition.on, "pull_request"), `${file} must run for pull requests`);
		assert.doesNotMatch(JSON.stringify(definition), /macos-latest|windows-latest|id-token|npm publish/);
	}
});

test("public, inside and workflow gates correspond exactly", () => {
	assertGateCorrespondence(source, matrix);
	const first = matrix[0];
	const replacement = "00000000-0000-4000-8000-000000000000";
	reject(
		() =>
			assertGateCorrespondence(source, [
				{ ...first, uuid: "00000000-0000-4000-8000-00000000000z" },
				...matrix.slice(1),
			]),
		/invalid gates/,
	);
	reject(() => assertGateCorrespondence(source, [...matrix, first]), /duplicate gates/);
	reject(() => assertGateCorrespondence(source, [...matrix, { name: "extra", uuid: replacement }]), /gates differ/);
	reject(() => assertGateCorrespondence(source, matrix.slice(1)), /gates differ/);
	const swapped = matrix.map((gate, index) =>
		index === 0 ? { ...gate, uuid: matrix[1].uuid } : index === 1 ? { ...gate, uuid: first.uuid } : gate,
	);
	reject(() => assertGateCorrespondence(source, swapped), /mapping differs/);
	reject(() => assertGateCorrespondence(source.replaceAll(first.uuid, replacement), matrix), /gates differ/);
	for (const index of [0, 1, 2, 3]) {
		let count = 0;
		const changed = source.replaceAll(first.uuid, () => (count++ === index ? replacement : first.uuid));
		assert.ok(count >= 4);
		reject(() => assertGateCorrespondence(changed, matrix), /gates differ|mapping differs/);
	}
	reject(
		() => assertRequiredGates(matrix.filter((gate) => gate.name !== "test-mcp-conformance").map((gate) => gate.name)),
		/missing required gate/,
	);
});

test("every root Vitest project is selected exactly once by the Alpine project gates", async () => {
	const config = (await import("../vitest.config.ts")).default;
	assert.ok(config.test, "missing Vitest test configuration");
	assert.ok(Array.isArray(config.test.projects), "missing Vitest project configuration");
	assertGateCorrespondence(source, matrix);
	const projects = await Promise.all(
		(config.test.projects as readonly TestProjectConfiguration[]).map((project) => describeVitestProject(project)),
	);
	const selectors = projectSelectors(matrix);
	const coverage = (actual = projects, selected = selectors) => assertProjectGateCoverage(actual, selected);
	coverage();
	const first = projects[0];
	assert.ok(first, "missing root Vitest projects");
	reject(() => coverage(projects.slice(1)), /configured Vitest projects differ/);
	reject(
		() => coverage([...projects, { name: "@earendil-works/pi-tui", path: "packages/tui" }]),
		/unknown Vitest project/,
	);
	reject(() => coverage([...projects, first]), /duplicate Vitest project/);
	reject(
		() => coverage(projects.map((project) => (project === first ? { ...project, name: "" } : project))),
		/Vitest project has no name/,
	);
	reject(
		() =>
			coverage(
				projects,
				selectors.filter((selector) => selector !== first.name),
			),
		/do not cover every configured Vitest project/,
	);
	reject(
		() => coverage(projects, [...selectors, "@earendil-works/pi-unknown"]),
		/selector does not name a configured Vitest project/,
	);
	reject(() => coverage(projects, [...selectors, first.name]), /duplicate Vitest project selector/);
});

test("export HTML report permits only the two DAC-dependent skips", () => {
	const allPassed = Array.from({ length: exportTestNames.length }, () => "passed");
	const dacBypass = ["skipped", "skipped", ...Array.from({ length: exportTestNames.length - 2 }, () => "passed")];
	assert.doesNotThrow(() => assertExportReport(syntheticExportReport(allPassed), "passed"));
	assert.doesNotThrow(() => assertExportReport(syntheticExportReport(dacBypass), "skipped"));

	const unrelatedSkip = [...allPassed];
	unrelatedSkip[2] = "skipped";
	assert.throws(() => assertExportReport(syntheticExportReport(unrelatedSkip), "skipped"));

	const failedTest = [...allPassed];
	failedTest[0] = "failed";
	assert.throws(() => assertExportReport(syntheticExportReport(failedTest), "passed"));

	const unknownStatus = [...allPassed];
	unknownStatus[0] = "unknown";
	assert.throws(() => assertExportReport(syntheticExportReport(unknownStatus), "passed"));

	const incomplete = allPassed.slice(0, -1);
	assert.throws(() => assertExportReport(syntheticExportReport(incomplete), "passed"));
});

test("coding-agent export HTML works from both cwd", () => {
	const sandbox = mkdtempSync(join(tmpdir(), "pi-export-html-cwd-"));
	try {
		const home = mkdtempSync(join(sandbox, "home-"));
		const temporary = mkdtempSync(join(sandbox, "tmp-"));
		const expectedFile = join(root, "packages/coding-agent/test/export-html-runtime.test.ts").replaceAll("\\", "/");
		const safeEnvironment = (source: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
			const env: NodeJS.ProcessEnv = {
				HOME: home,
				USERPROFILE: home,
				TMPDIR: temporary,
				TMP: temporary,
				TEMP: temporary,
				PI_OFFLINE: "1",
				PI_NO_LOCAL_LLM: "1",
			};
			for (const key of ["PATH", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT", "ICU_DATA", "LD_LIBRARY_PATH"])
				if (source[key] !== undefined) env[key] = source[key];
			assert.equal(env.PI_SYNTHETIC_TOKEN, undefined);
			assert.equal(env.NODE_OPTIONS, undefined);
			return env;
		};
		const run = (cwd: string, outputFile: string): VitestJson => {
			const result = spawnSync(
				process.execPath,
				[
					join(root, "node_modules/vitest/dist/cli.js"),
					"run",
					"--config",
					join(root, "vitest.config.ts"),
					"--project",
					"@earendil-works/pi-coding-agent",
					"test/export-html-runtime.test.ts",
					"--reporter=json",
					"--outputFile",
					outputFile,
				],
				{
					cwd,
					env: safeEnvironment({
						...process.env,
						PI_SYNTHETIC_TOKEN: "not-forwarded",
						NODE_OPTIONS: `--require=${join(sandbox, "not-forwarded.cjs")}`,
					}),
					encoding: "utf8",
					timeout: 120_000,
					maxBuffer: 64 * 1024,
				},
			);
			assert.equal(result.error, undefined, result.error?.message);
			assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
			return JSON.parse(readFileSync(outputFile, "utf8")) as VitestJson;
		};
		const outputs = [
			run(root, join(temporary, "root.json")),
			run(join(root, "packages/coding-agent"), join(temporary, "package.json")),
		];
		const permissionStatus: PermissionStatus = canReproduceEacces() ? "passed" : "skipped";
		const assertions = outputs.map((output) => {
			const file = output.testResults[0];
			assert.ok(file);
			assert.equal(file.name.replaceAll("\\", "/"), expectedFile);
			return assertExportReport(output, permissionStatus);
		});
		assert.deepEqual(assertions[0], assertions[1]);
	} finally {
		rmSync(sandbox, { recursive: true, force: true });
	}
});

test("Vitest GitHub annotations use paths relative to the checkout", () => {
	const script = `
		import { join } from "node:path";
		import config from "./vitest.config.ts";
		const reporter = config.test.reporters.find((entry) => Array.isArray(entry) && entry[0] === "github-actions");
		if (!reporter) process.exit(1);
		process.stdout.write(reporter[1].onWritePath(join(process.cwd(), "packages/agent/test/example.test.ts")));
	`;
	const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
		cwd: new URL("../", import.meta.url),
		env: { ...process.env, GITHUB_ACTIONS: "true" },
		encoding: "utf8",
	});
	assert.equal(output, "packages/agent/test/example.test.ts");
});

test("build, checks, tests and CodeQL run on pushes and PRs to TARGET without skipped jobs", () => {
	for (const jobName of ["gate", "analyze"]) {
		const workflow = workflowWithJob(jobName);
		assert.ok(workflow.definition.on.push);
		const job = workflow.definition.jobs?.[jobName];
		assert.ok(job, `missing ${jobName} definition`);
		assert.equal(job.needs, undefined);
		assert.equal(
			job.if,
			"${" + "{ github.event_name == 'push' || (vars.TARGET != '' && github.base_ref == vars.TARGET) }}",
		);
		assert.ok(
			job.steps?.every((step) => step.if === undefined),
			`${jobName} has a conditionally skipped step`,
		);
	}
	const gate = gateWorkflow.definition.jobs?.gate;
	assert.ok(gate, "missing gate definition");
	assert.equal(gate.name, "${" + "{ matrix.gate.name }}");
	assert.equal(gate.strategy?.["fail-fast"], false);
	assert.equal(gate.steps?.find((step) => step.run)?.run, "./sentry --${" + "{ matrix.gate.uuid }}");
	for (const requirement of [
		"node:26.13.1-alpine3.23",
		"./sentry inside",
		"icu-data-full",
		"build-base",
		"libxcb-dev",
		"npm ci --ignore-scripts",
		"npm run build",
		"npm run check",
		"npm run test:scripts",
		"npm run test --workspace packages/tui",
		"--project @earendil-works/pi-coding-agent",
		"node node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-agent-core --maxWorkers 2",
		"./test.sh node node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-ai --maxWorkers 2",
		"node node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-codemode --maxWorkers 2",
		"./test.sh npm run test:mcp-conformance",
		"--project @earendil-works/pi-schema",
		"node node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-telemetry --maxWorkers 2",
	]) {
		assert.ok(source.includes(requirement), `missing ${requirement}`);
	}
});
