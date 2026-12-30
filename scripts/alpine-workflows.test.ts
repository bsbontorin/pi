import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { TestProjectConfiguration } from "vitest/config";
import { parse } from "yaml";
import { assertGateCorrespondence, assertRequiredGates } from "./sentry-gates.ts";

type Gate = {
	name: string;
	uuid: string;
};

type WorkflowStep = {
	if?: string;
	run?: string;
};

type WorkflowJob = {
	name?: string;
	needs?: unknown;
	if?: string;
	steps?: WorkflowStep[];
	strategy?: {
		"fail-fast"?: boolean;
		matrix?: {
			gate?: Gate[];
		};
	};
};

type WorkflowDefinition = {
	name: string;
	on: Record<string, unknown>;
	jobs?: Record<string, WorkflowJob>;
};

type Workflow = {
	file: string;
	definition: WorkflowDefinition;
};

const directory = new URL("../.github/workflows/", import.meta.url);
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

function gateMatrix(): Gate[] {
	const matrix = workflowWithJob("gate").definition.jobs?.gate?.strategy?.matrix?.gate;
	assert.ok(matrix, "missing Alpine gate matrix");
	return matrix;
}

type VitestProject = {
	name: string;
	path: string;
};

const expectedVitestProjects: readonly VitestProject[] = [
	{ name: "@earendil-works/pi-agent-core", path: "packages/agent" },
	{ name: "@earendil-works/pi-ai", path: "packages/ai" },
	{ name: "@earendil-works/pi-codemode", path: "packages/codemode" },
	{ name: "@earendil-works/pi-coding-agent", path: "packages/coding-agent" },
	{ name: "pi-coding-agent-isolated", path: "packages/coding-agent/vitest.isolated.config.ts" },
	{ name: "@earendil-works/pi-mcp", path: "packages/mcp" },
	{ name: "@earendil-works/pi-schema", path: "packages/schema" },
	{ name: "@earendil-works/pi-telemetry", path: "packages/telemetry" },
];

type ObjectConfig = Record<string, unknown>;

function asObject(value: unknown, description: string): ObjectConfig {
	assert.ok(value !== null && typeof value === "object" && !Array.isArray(value), `${description} must be an object`);
	return value as ObjectConfig;
}

function projectName(value: unknown, description: string): string {
	assert.ok(typeof value === "string" && value.length > 0, `${description} has no project name`);
	return value;
}

function projectPath(value: string, root: string): string {
	return resolve(isAbsolute(value) ? value : join(root, value));
}

function relativeProjectPath(path: string, root: string): string {
	return relative(root, path) || ".";
}

async function describeVitestProject(project: TestProjectConfiguration, root: string): Promise<VitestProject> {
	if (typeof project === "string") {
		const path = projectPath(project, root);
		if (project.endsWith(".ts")) {
			const loaded = asObject((await import(pathToFileURL(path).href)).default, project);
			const config = asObject(loaded.test, `${project} test configuration`);
			return { name: projectName(config.name, project), path: relativeProjectPath(path, root) };
		}
		const packageJson = asObject(
			JSON.parse(readFileSync(join(path, "package.json"), "utf8")),
			`${project} package.json`,
		);
		return { name: projectName(packageJson.name, `${project} package.json`), path: relativeProjectPath(path, root) };
	}

	const config = asObject(project, "inline Vitest project");
	const path = config.root;
	assert.ok(typeof path === "string", "inline Vitest project has no root");
	const testConfig = asObject(config.test, "inline Vitest project test configuration");
	return { name: projectName(testConfig.name, "inline Vitest project"), path: relativeProjectPath(path, root) };
}

function projectSelectors(source: string, matrix: readonly Gate[]): string[] {
	const commands = new Map(
		[...source.matchAll(/^\s*--([0-9a-f-]+)\)\s*(.+) ;;$/gm)].map(([, uuid, command]) => [uuid, command]),
	);
	const selectors: string[] = [];
	for (const gate of matrix) {
		const command = commands.get(gate.uuid);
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

function assertProjectGateCoverage(
	projects: readonly VitestProject[],
	expectedProjects: readonly VitestProject[],
	selectors: readonly string[],
): void {
	const expectedByName = new Map<string, string>();
	for (const project of expectedProjects) {
		assert.ok(project.name.length > 0, "expected Vitest project has no name");
		assert.equal(expectedByName.has(project.name), false, `duplicate expected Vitest project: ${project.name}`);
		expectedByName.set(project.name, project.path);
	}

	const actualNames = new Set<string>();
	for (const project of projects) {
		assert.ok(project.name.length > 0, "Vitest project has no name");
		assert.equal(actualNames.has(project.name), false, `duplicate Vitest project: ${project.name}`);
		actualNames.add(project.name);
		assert.ok(expectedByName.has(project.name), `unknown Vitest project: ${project.name}`);
		assert.equal(project.path, expectedByName.get(project.name), `Vitest project path differs: ${project.name}`);
	}
	assert.deepEqual(
		[...actualNames].sort(),
		[...expectedByName.keys()].sort(),
		"configured Vitest projects differ from the expected project set",
	);

	const selectedNames = new Set<string>();
	for (const selector of selectors) {
		assert.ok(expectedByName.has(selector), `selector does not name a configured Vitest project: ${selector}`);
		assert.equal(selectedNames.has(selector), false, `duplicate Vitest project selector: ${selector}`);
		selectedNames.add(selector);
	}
	assert.deepEqual(
		[...selectedNames].sort(),
		[...actualNames].sort(),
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
	const source = readFileSync(new URL("../sentry", import.meta.url), "utf8");
	const matrix = gateMatrix();
	assertGateCorrespondence(source, matrix);
	assertRequiredGates(matrix.map((gate) => gate.name));

	const first = matrix[0];
	const invalid = { ...first, uuid: "00000000-0000-4000-8000-00000000000z" };
	assert.throws(() => assertGateCorrespondence(source, [invalid, ...matrix.slice(1)]), /invalid gates/);
	assert.throws(() => assertGateCorrespondence(source, [...matrix, first]), /duplicate gates/);
	assert.throws(() => assertGateCorrespondence(source, matrix.slice(1)), /gates differ/);
	const swapped = matrix.map((gate, i) =>
		i === 0 ? { ...gate, uuid: matrix[1].uuid } : i === 1 ? { ...gate, uuid: first.uuid } : gate,
	);
	assert.throws(() => assertGateCorrespondence(source, swapped), /mapping differs/);
	assert.throws(
		() => assertGateCorrespondence(source.replaceAll(first.uuid, "00000000-0000-4000-8000-000000000000"), matrix),
		/gates differ/,
	);
	const replacement = "00000000-0000-4000-8000-000000000000";
	for (const index of [0, 1, 2, 3]) {
		let count = 0;
		const changed = source.replaceAll(first.uuid, () => (count++ === index ? replacement : first.uuid));
		assert.ok(count >= 4);
		assert.throws(() => assertGateCorrespondence(changed, matrix), /gates differ|mapping differs/);
	}
	assert.throws(
		() => assertRequiredGates(matrix.filter((gate) => gate.name !== "test-mcp-conformance").map((gate) => gate.name)),
		/missing required gate/,
	);
});

test("every root Vitest project is selected exactly once by the Alpine project gates", async () => {
	const config = (await import("../vitest.config.ts")).default;
	assert.ok(config.test, "missing Vitest test configuration");
	assert.ok(Array.isArray(config.test.projects), "missing Vitest project configuration");
	const sentry = readFileSync(new URL("../sentry", import.meta.url), "utf8");
	const matrix = gateMatrix();
	assertGateCorrespondence(sentry, matrix);
	assertRequiredGates(matrix.map((gate) => gate.name));

	const root = fileURLToPath(new URL("../", import.meta.url));
	const projects = await Promise.all(
		(config.test.projects as readonly TestProjectConfiguration[]).map((project) =>
			describeVitestProject(project, root),
		),
	);
	const selectors = projectSelectors(sentry, matrix);
	assertProjectGateCoverage(projects, expectedVitestProjects, selectors);

	const first = projects[0];
	assert.ok(first, "missing root Vitest projects");
	assert.throws(
		() => assertProjectGateCoverage(projects.slice(1), expectedVitestProjects, selectors),
		/configured Vitest projects differ/,
	);
	assert.throws(
		() =>
			assertProjectGateCoverage(
				[...projects, { name: "@earendil-works/pi-tui", path: "packages/tui" }],
				expectedVitestProjects,
				selectors,
			),
		/unknown Vitest project/,
	);
	assert.throws(
		() => assertProjectGateCoverage([...projects, first], expectedVitestProjects, selectors),
		/duplicate Vitest project/,
	);
	assert.throws(
		() =>
			assertProjectGateCoverage(
				projects.map((project) => (project === first ? { ...project, name: "" } : project)),
				expectedVitestProjects,
				selectors,
			),
		/Vitest project has no name/,
	);
	assert.throws(
		() =>
			assertProjectGateCoverage(
				projects,
				expectedVitestProjects,
				selectors.filter((selector) => selector !== first.name),
			),
		/do not cover every configured Vitest project/,
	);
	assert.throws(
		() => assertProjectGateCoverage(projects, expectedVitestProjects, [...selectors, "@earendil-works/pi-unknown"]),
		/selector does not name a configured Vitest project/,
	);
	assert.throws(
		() => assertProjectGateCoverage(projects, expectedVitestProjects, [...selectors, first.name]),
		/duplicate Vitest project selector/,
	);
	assert.throws(
		() => assertRequiredGates(matrix.filter((gate) => gate.name !== "test-ai").map((gate) => gate.name)),
		/missing required gate/,
	);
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
	const gate = workflowWithJob("gate").definition.jobs?.gate;
	assert.ok(gate, "missing gate definition");
	assert.equal(gate.name, "${" + "{ matrix.gate.name }}");
	assert.equal(gate.strategy?.["fail-fast"], false);
	assert.equal(gate.steps?.find((step) => step.run)?.run, "./sentry --${" + "{ matrix.gate.uuid }}");
	const sentry = readFileSync(new URL("../sentry", import.meta.url), "utf8");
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
		assert.ok(sentry.includes(requirement), `missing ${requirement}`);
	}
});
