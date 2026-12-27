import assert from "node:assert/strict";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const requiredGates = [
	"build",
	"check",
	"test-scripts",
	"test-tui",
	"test-agent",
	"test-agent-core",
	"test-ai",
	"test-codemode",
	"test-mcp",
	"test-mcp-conformance",
	"test-schema",
	"test-telemetry",
];

type GateMapping = {
	name: string;
	uuid: string;
};

export type SentryGates = {
	public: string[];
	inside: string[];
	commands: string[];
	mapping: GateMapping[];
};

// Parse the actual shell dispatch and help mapping, failing closed on structural changes.
export function sentryGates(source: string): SentryGates {
	const outer = source.match(/^case "\$\{1:-\}" in\s*\n\s*([^\n]+)\)/m);
	const inside = source.match(/case "\$2" in\s*\n\s*([^\n]+)\)\s*;;/);
	const dispatch = source.match(/npm run build\s*\n\s*case "\$2" in\s*\n([\s\S]*?)\n\s*esac/);
	const help = source.match(/printf '%s\\n' ('[a-z][^\n]+)\n\s*;;\n\s*\*\)/);
	assert.ok(outer && inside && dispatch && help, "could not identify sentry gate cases and help");
	const flags = (pattern: string): string[] =>
		pattern.split("|").map((flag) => {
			assert.ok(flag.startsWith("--") && uuid.test(flag.slice(2)), `invalid gate pattern: ${flag}`);
			return flag.slice(2);
		});
	const commands = [...dispatch[1].matchAll(/^\s*--([^\s)]+)\)/gm)].map((match) => match[1]);
	const mapping = [...help[1].matchAll(/'([a-z][a-z0-9-]*) --([^']+)'/g)].map(([, name, id]) => ({ name, uuid: id }));
	assert.ok(commands.length && mapping.length, "no inside gate commands or help mapping found");
	return { public: flags(outer[1].trim()), inside: flags(inside[1].trim()), commands, mapping };
}

export function assertRequiredGates(gates: readonly string[]): void {
	for (const gate of requiredGates) assert.ok(gates.includes(gate), `missing required gate: ${gate}`);
	assert.equal(gates.length, requiredGates.length, "unexpected gate count");
}

export function assertGateExpectations(
	source: string,
	expectations: Record<string, readonly (string | RegExp)[]>,
): void {
	assert.deepEqual(
		Object.keys(expectations).sort(),
		sentryGates(source)
			.mapping.map((gate) => gate.name)
			.sort(),
		"inside command expectation gates differ from sentry gates",
	);
}

export function assertGateCorrespondence(source: string, matrix: readonly { name: string; uuid: string }[]): void {
	const parsed = sentryGates(source);
	for (const [name, gates] of Object.entries({
		public: parsed.public,
		inside: parsed.inside,
		commands: parsed.commands,
		matrix: matrix.map((gate) => gate.uuid),
		help: parsed.mapping.map((gate) => gate.uuid),
	})) {
		assert.ok(
			gates.length && gates.every((gate) => typeof gate === "string" && uuid.test(gate)),
			`${name} has invalid gates`,
		);
		assert.equal(new Set(gates).size, gates.length, `${name} has duplicate gates`);
		assert.deepEqual([...gates].sort(), [...parsed.public].sort(), `${name} gates differ from public sentry gates`);
	}
	for (const group of [matrix, parsed.mapping]) {
		const names = group.map((gate) => gate.name);
		assert.equal(new Set(names).size, names.length, "duplicate gate names");
		assertRequiredGates(names);
	}
	for (const gate of matrix)
		assert.ok(
			parsed.mapping.some((item) => item.name === gate.name && item.uuid === gate.uuid),
			`mapping differs for ${gate.name}`,
		);
}
