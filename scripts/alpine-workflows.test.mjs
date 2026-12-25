import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { assertGateCorrespondence, assertRequiredGates, sentryGates } from "./sentry-gates.mjs";

const directory = new URL("../.github/workflows/", import.meta.url);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const workflows = readdirSync(directory).map((file) => ({
	file,
	definition: parse(readFileSync(join(directory.pathname, file), "utf8")),
}));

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
	const matrix = workflows.find(({ definition }) => definition.jobs?.gate).definition.jobs.gate.strategy.matrix.gate;
	assertGateCorrespondence(source, matrix);
	assertRequiredGates(matrix);

	// Control options must not be mistaken for execution gates.
	assert.ok(!sentryGates(source).public.includes("help"));
	assert.ok(!sentryGates(source).public.includes("inside"));

	const publicOnly = source.replace("  --build|--check", "  --extra|--build|--check");
	const insideOnly = source.replace("      --build|--check", "      --extra|--build|--check");
	const commandOnly = source.replace("      --check) npm run check ;;", "      --extra) : ;;\n      --check) npm run check ;;");
	for (const changed of [publicOnly, insideOnly, commandOnly]) {
		assert.notEqual(changed, source, "regression mutation must change the source");
		assert.throws(() => assertGateCorrespondence(changed, matrix), /gates differ/);
	}
	assert.throws(() => assertGateCorrespondence(source, [...matrix, "extra"]), /gates differ/);
	assert.throws(() => assertGateCorrespondence(source, matrix.slice(1)), /gates differ/);
	assert.throws(() => assertGateCorrespondence(source, [...matrix, matrix[0]]), /duplicate gates/);

	const aligned = publicOnly
		.replace("      --build|--check", "      --extra|--build|--check")
		.replace("      --check) npm run check ;;", "      --extra) : ;;\n      --check) npm run check ;;");
	assert.doesNotThrow(() => assertGateCorrespondence(aligned, [...matrix, "extra"]));

	// Even coordinated removal from every dispatch case and the matrix is forbidden.
	const removed = source.replaceAll(/\|--test-mcp(?=[|)])/g, "")
		.replace(/^\s*--test-mcp\) .* ;;\n/m, "");
	const reducedMatrix = matrix.filter((gate) => gate !== "test-mcp");
	assert.notEqual(removed, source, "regression mutation must change the source");
	assert.doesNotThrow(() => assertGateCorrespondence(removed, reducedMatrix));
	assert.throws(() => assertRequiredGates(reducedMatrix), /missing required gate: test-mcp/);
	assert.throws(() => assertRequiredGates(matrix.filter((gate) => gate !== "test-mcp-conformance")), /missing required gate: test-mcp-conformance/);
});

test("every root Vitest project is selected by an Alpine gate", async () => {
	const config = (await import("../vitest.config.ts")).default;
	const sentry = readFileSync(new URL("../sentry", import.meta.url), "utf8");
	const matrix = workflows.find(({ definition }) => definition.jobs?.gate).definition.jobs.gate.strategy.matrix.gate;
	const selectedProjects = new Set();
	for (const [, flag, command] of sentry.matchAll(/^\s*--([\w-]+)\) (.+) ;;$/gm)) {
		if (!matrix.includes(flag)) continue;
		const args = command.split(/\s+/);
		for (let i = 0; i < args.length; i++) {
			if (args[i] === "--project") selectedProjects.add(args[i + 1]);
		}
	}
	for (const project of config.test.projects) {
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
		const workflow = workflows.find(({ definition }) => definition.jobs?.[jobName]);
		assert.ok(workflow, `missing ${jobName} job`);
		assert.ok(workflow.definition.on.push);
		const job = workflow.definition.jobs[jobName];
		assert.equal(job.needs, undefined);
		assert.equal(job.if, "${{ github.event_name == 'push' || (vars.TARGET != '' && github.base_ref == vars.TARGET) }}");
		assert.ok(job.steps.every((step) => step.if === undefined), `${jobName} has a conditionally skipped step`);
	}
	const gate = workflows.find(({ definition }) => definition.jobs?.gate).definition.jobs.gate;
	assert.equal(gate.name, "${{ matrix.gate }}");
	assert.equal(gate.strategy["fail-fast"], false);
	assert.equal(gate.steps.find((step) => step.run)?.run, "./sentry --${{ matrix.gate }}");
	const sentry = readFileSync(new URL("../sentry", import.meta.url), "utf8");
	for (const requirement of [
		"node:26.13.1-alpine3.23",
		"./sentry --inside",
		"icu-data-full",
		"build-base",
		"libxcb-dev",
		"npm ci --ignore-scripts",
		"npm run build",
		"npm run check",
		"npm run test:scripts",
		"npm run test --workspace packages/tui",
		"--project @earendil-works/pi-coding-agent",
		"--test-agent-core) node node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-agent-core --maxWorkers 2",
		"--test-ai) ./test.sh node node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-ai --maxWorkers 2",
		"--test-codemode) node node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-codemode --maxWorkers 2",
		"--test-mcp-conformance) ./test.sh npm run test:mcp-conformance",
		"--project @earendil-works/pi-schema",
		"--test-telemetry) node node_modules/vitest/dist/cli.js --run --project @earendil-works/pi-telemetry --maxWorkers 2",
	]) {
		assert.ok(sentry.includes(requirement), `missing ${requirement}`);
	}
});
