import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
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

test("every root Vitest project is selected by an Alpine gate", async () => {
	const config = (await import("../vitest.config.ts")).default;
	assert.ok(config.test, "missing Vitest test configuration");
	const sentry = readFileSync(new URL("../sentry", import.meta.url), "utf8");
	const matrix = gateMatrix();
	const selectedProjects = new Set<string>();
	for (const [, flag, command] of sentry.matchAll(/^\s*--([\w-]+)\) (.+) ;;$/gm)) {
		if (!matrix.some((gate) => gate.uuid === flag)) continue;
		const args = command.split(/\s+/);
		for (let i = 0; i < args.length; i++) {
			if (args[i] === "--project") selectedProjects.add(args[i + 1]);
		}
	}
	for (const project of config.test.projects as string[]) {
		assert.equal(typeof project, "string", "review non-string Vitest project configuration");
		const path = new URL(`../${project}`, import.meta.url);
		const name = project.endsWith(".ts")
			? (await import(path.href)).default.test.name
			: JSON.parse(readFileSync(new URL(`${project}/package.json`, new URL("../", import.meta.url)), "utf8")).name;
		assert.equal(typeof name, "string", `${project} has no project name`);
		assert.ok(selectedProjects.has(name), `${project} (${name}) has no Alpine gate`);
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
