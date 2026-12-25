import assert from "node:assert/strict";

// Fail closed if the shell structure changes: these are the actual dispatch and
// validation cases, not the usage text or the help/inside control flags.
export function sentryGates(source) {
	const outer = source.match(/^case "\$\{1:-\}" in\s*\n\s*([^\n]+)\)/m);
	const inside = source.match(/case "\$2" in\s*\n\s*([^\n]+)\)\s*;;/);
	const dispatch = source.match(/npm run build\s*\n\s*case "\$2" in\s*\n([\s\S]*?)\n\s*esac/);
	assert.ok(outer && inside && dispatch, "could not identify sentry gate cases");
	const flags = (pattern) => pattern.split("|").map((flag) => {
		assert.match(flag, /^--[a-z][a-z0-9-]*$/, `invalid gate pattern: ${flag}`);
		return flag.slice(2);
	});
	const commands = [...dispatch[1].matchAll(/^\s*--([a-z][a-z0-9-]*)\)/gm)].map((match) => match[1]);
	assert.ok(commands.length > 0, "no inside gate commands found");
	return { public: flags(outer[1].trim()), inside: flags(inside[1].trim()), commands };
}

// Independent minimum contract: coordinated removal from both CI and sentry
// must not silently remove an established check. Additional gates are allowed.
const requiredGates = [
	"build", "check", "test-scripts", "test-tui", "test-agent", "test-agent-core",
	"test-ai", "test-codemode", "test-mcp", "test-mcp-conformance", "test-schema", "test-telemetry",
];

export function assertRequiredGates(gates) {
	for (const gate of requiredGates) {
		assert.ok(gates.includes(gate), `missing required gate: ${gate}`);
	}
}

export function assertGateExpectations(source, expectations) {
	assert.deepEqual(
		Object.keys(expectations).sort(),
		[...sentryGates(source).commands].sort(),
		"inside command expectation gates differ from sentry gates",
	);
}

export function assertGateCorrespondence(source, matrix) {
	const groups = { ...sentryGates(source), matrix };
	for (const [name, gates] of Object.entries(groups)) {
		assert.ok(Array.isArray(gates) && gates.length > 0, `${name} must contain gates`);
		assert.ok(gates.every((gate) => typeof gate === "string" && /^[a-z][a-z0-9-]*$/.test(gate)), `${name} has invalid gates`);
		assert.equal(new Set(gates).size, gates.length, `${name} has duplicate gates`);
	}
	for (const name of ["inside", "commands", "matrix"]) {
		assert.deepEqual([...groups[name]].sort(), [...groups.public].sort(), `${name} gates differ from public sentry gates`);
	}
}
