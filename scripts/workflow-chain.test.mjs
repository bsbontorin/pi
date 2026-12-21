import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { parse } from "yaml";

const directory = fileURLToPath(new URL("../.github/workflows/", import.meta.url));
const ids = {
	ci: "df2241e5-bab4-4d2b-b2f0-a9ec84faf735",
	preview: "f843b578-530a-4b59-bc40-89c68e03dcae",
	catalog: "5ab6d4a0-ac65-466a-9ceb-4e429e37001c",
	nix: "09ae093a-5634-4f89-b09a-f0c5e6e50f91",
	codeql: "2a2ba093-db7c-4987-9b3a-cab2b0c345a5",
};
const readWorkflow = (id) => parse(readFileSync(join(directory, `${id}.yml`), "utf8"));
const workflows = Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, readWorkflow(id)]));
const target = "550e8400-e29b-41d4-a716-446655440000";

function eligible(expression, github, configuredTarget = target) {
	const js = expression.trim().replace(/^\$\{\{\s*/, "").replace(/\s*\}\}$/, "");
	return Boolean(runInNewContext(js, { github, vars: { TARGET: configuredTarget } }));
}

const targetPush = { event_name: "push", ref_type: "branch", ref_name: target };
const otherPush = { event_name: "push", ref_type: "branch", ref_name: "other" };
const tagPush = { event_name: "push", ref_type: "tag", ref_name: "v1.2.3" };
const pullRequest = { event_name: "pull_request", base_ref: target, ref_type: "branch", ref_name: "1/merge" };

test("workflow files and names are UUID v4 and have no scheduled triggers", () => {
	const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
	for (const file of readdirSync(directory).filter((name) => name.endsWith(".yml"))) {
		const workflow = parse(readFileSync(join(directory, file), "utf8"));
		assert.match(file.slice(0, -4), uuid);
		assert.equal(workflow.name, file.slice(0, -4));
		assert.ok(!workflow.on?.schedule, `${file} must not run on a schedule`);
	}
});

test("CI calls reusable preview and catalog only after all CI jobs succeed", () => {
	const ci = workflows.ci.jobs;
	const checks = ["build-check", "pi-roam-checks", "pi-roam-register-floor", "test", "mcp-conformance"];
	for (const name of ["preview", "catalog"]) {
		assert.deepEqual(ci[name].needs, checks);
		assert.equal(ci[name].uses, `./.github/workflows/${ids[name]}.yml`);
		assert.ok(Object.hasOwn(workflows[name].on, "workflow_call"));
		assert.ok(!Object.hasOwn(workflows[name].on, "workflow_run"));
		assert.equal(eligible(ci[name].if, targetPush), true);
		assert.equal(eligible(ci[name].if, otherPush), false);
		assert.equal(eligible(ci[name].if, pullRequest), false);
		assert.equal(eligible(ci[name].if, targetPush, ""), false);
	}
	assert.equal(eligible(ci.preview.if, tagPush), true);
	assert.equal(eligible(ci.catalog.if, tagPush), false);
});

test("preview publication is limited to trusted pushes and checks out TARGET scripts", () => {
	const job = workflows.preview.jobs.publish;
	assert.equal(eligible(job.if, targetPush), true);
	assert.equal(eligible(job.if, otherPush), false);
	assert.equal(eligible(job.if, pullRequest), false);
	assert.equal(eligible(job.if, tagPush), true);
	assert.equal(eligible(job.if, targetPush, ""), false);
	assert.equal(job.permissions["id-token"], "write");
	assert.equal(job.permissions.contents, "read");
	assert.equal(job.steps.find((step) => step.name === "Check out scripts").with.ref, "${{ vars.TARGET }}");
	assert.match(job.steps.find((step) => step.name === "Publish").run, /--event push/);
});

test("catalog calls Nix after success on TARGET, preserving the exact CI commit", () => {
	const ci = workflows.ci.jobs;
	assert.equal(ci.nix.needs, "catalog");
	assert.equal(ci.nix.uses, `./.github/workflows/${ids.nix}.yml`);
	assert.ok(Object.hasOwn(workflows.nix.on, "workflow_call"));
	assert.ok(!Object.hasOwn(workflows.nix.on, "workflow_run"));
	assert.equal(eligible(ci.nix.if, targetPush), true);
	for (const event of [otherPush, tagPush, pullRequest]) assert.equal(eligible(ci.nix.if, event), false);
	assert.equal(workflows.catalog.jobs.generate.env.SOURCE_REF, "${{ (github.event_name == 'workflow_dispatch' && inputs.source_ref) || github.sha }}");
	assert.equal(workflows.catalog.jobs.publish.env.SOURCE_REF, "${{ needs.generate.outputs.sha }}");
	assert.equal(workflows.nix.jobs.pin.steps.find((step) => step.name === "Checkout").with.ref, "${{ github.sha }}");
	assert.equal(workflows.nix.jobs.build.steps.find((step) => step.name === "Checkout").with.ref, "${{ github.sha }}");
});

test("CI and environment workflows limit their default token permissions", () => {
	const environment = readWorkflow("4f105327-dc54-4a1a-853d-46664d4590e6");
	assert.deepEqual(workflows.ci.permissions, { contents: "read" });
	assert.deepEqual(environment.permissions, { contents: "read" });
});

test("CodeQL continues to analyze PRs targeting TARGET", () => {
	const codeql = workflows.codeql;
	assert.ok(Object.hasOwn(codeql.on, "pull_request"));
	assert.equal(eligible(codeql.jobs.analyze.if, pullRequest), true);
	assert.equal(eligible(codeql.jobs.analyze.if, { ...pullRequest, base_ref: "other" }), false);
	assert.equal(eligible(codeql.jobs.analyze.if, pullRequest, ""), false);
});
