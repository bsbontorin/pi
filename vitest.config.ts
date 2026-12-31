import { globSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import type { afterAll as AfterAll, afterEach as AfterEach, beforeAll as BeforeAll } from "vitest";
import type { AliasOptions } from "vite";
import { configDefaults, defineConfig, mergeConfig } from "vitest/config";

export const workspaceSourcePaths = {
	telemetryIndex: fileURLToPath(new URL("./packages/telemetry/src/index.ts", import.meta.url)),
	telemetryTesting: fileURLToPath(new URL("./packages/telemetry/src/testing/index.ts", import.meta.url)),
	mcpIndex: fileURLToPath(new URL("./packages/mcp/src/index.ts", import.meta.url)),
	mcpConfigSchema: fileURLToPath(new URL("./packages/mcp/src/config-schema.ts", import.meta.url)),
	mcpOAuth: fileURLToPath(new URL("./packages/mcp/src/oauth/index.ts", import.meta.url)),
	mcpTesting: fileURLToPath(new URL("./packages/mcp/src/testing/index.ts", import.meta.url)),
	aiIndex: fileURLToPath(new URL("./packages/ai/src/index.ts", import.meta.url)),
	aiCompat: fileURLToPath(new URL("./packages/ai/src/compat.ts", import.meta.url)),
	aiModels: fileURLToPath(new URL("./packages/ai/src/models.ts", import.meta.url)),
	aiOAuth: fileURLToPath(new URL("./packages/ai/src/oauth.ts", import.meta.url)),
	aiApi: fileURLToPath(new URL("./packages/ai/src/api", import.meta.url)),
	aiProviders: fileURLToPath(new URL("./packages/ai/src/providers", import.meta.url)),
	aiUtils: fileURLToPath(new URL("./packages/ai/src/utils", import.meta.url)),
	agentIndex: fileURLToPath(new URL("./packages/agent/src/index.ts", import.meta.url)),
	codemodeIndex: fileURLToPath(new URL("./packages/codemode/src/index.ts", import.meta.url)),
	codemodeDeclarations: fileURLToPath(new URL("./packages/codemode/src/declarations.ts", import.meta.url)),
	codemodeDiscovery: fileURLToPath(new URL("./packages/codemode/src/discovery.ts", import.meta.url)),
	codemodeSource: fileURLToPath(new URL("./packages/codemode/src/source.ts", import.meta.url)),
	codingAgentIndex: fileURLToPath(new URL("./packages/coding-agent/src/index.ts", import.meta.url)),
	tuiIndex: fileURLToPath(new URL("./packages/tui/src/index.ts", import.meta.url)),
} as const;

/**
 * The test files under `root` matching `include` that need a fresh module graph: those that mock modules
 * (`vi.mock`, `vi.doMock`), whose mocks a worker shared by several files (`isolate: false`) would keep for the files
 * after them, and those that say so in a line `// vitest: isolated (<why>)` (they rely on module state no other file
 * touched). They run isolated in a project of their own and the rest share workers; a file moves by itself.
 */
export function isolatedTestFiles(root: string, include: readonly string[]): string[] {
	return globSync([...include], { cwd: root, exclude: (file) => file.includes("node_modules") }).filter((file) =>
		/\bvi\.(?:mock|doMock)\(|^\/\/ vitest: isolated\b/m.test(readFileSync(`${root}/${file}`, "utf8")),
	);
}

/** This file is both the root config and the shared-worker setup file. */
export const SHARED_WORKER_SETUP = fileURLToPath(new URL("./vitest.config.ts", import.meta.url));

type Hook = () => unknown;

type RuntimeGlobals = typeof globalThis & {
	beforeAll?: typeof BeforeAll;
	afterEach?: typeof AfterEach;
	afterAll?: typeof AfterAll;
	vi?: { useRealTimers: () => void };
};

const beforeFile: Hook[] = [];
const afterTest: Hook[] = [];
const afterFile: Hook[] = [];

/** Runs `hook` before the tests of each test file from the one that registered it on (that file included). */
export function beforeEachFile(hook: Hook): void {
	beforeFile.push(hook);
}

/** Runs `hook` after each test, as a support module's top-level `afterEach` did. */
export function afterEachTest(hook: Hook): void {
	afterTest.push(hook);
}

/** Runs `hook` after the tests of each test file, as a support module's top-level `afterAll` did. */
export function afterEachFile(hook: Hook): void {
	afterFile.push(hook);
}

/** Runs the `beforeEachFile` hooks in the order they were registered. */
export function runBeforeEachFile(): Promise<void> {
	return runAll(beforeFile);
}

/** Runs the `afterEachTest` hooks, the last registered first (Vitest's order for after-hooks). */
export function runAfterEachTest(): Promise<void> {
	return runAll(afterTest.toReversed());
}

/** Runs the `afterEachFile` hooks, the last registered first. */
export function runAfterEachFile(): Promise<void> {
	return runAll(afterFile.toReversed());
}

// Every hook runs even when one before it failed, as separate Vitest hooks would; the first failure is thrown.
async function runAll(hooks: readonly Hook[]): Promise<void> {
	const failures: unknown[] = [];
	for (const hook of hooks) {
		try {
			await hook();
		} catch (error) {
			failures.push(error);
		}
	}
	if (failures.length === 1) throw failures[0];
	if (failures.length > 1) throw new AggregateError(failures, "support hooks failed");
}

function registerSharedWorkerSetup(): void {
	const runtime = globalThis as RuntimeGlobals;
	if (!runtime.beforeAll || !runtime.afterEach || !runtime.afterAll || !runtime.vi) return;

	let environment: Record<string, string | undefined> = {};
	let directory = "";

	runtime.beforeAll(() => {
		environment = { ...process.env };
		directory = process.cwd();
	});
	runtime.beforeAll(runBeforeEachFile);
	runtime.afterEach(runAfterEachTest);
	runtime.afterAll(runAfterEachFile);
	runtime.afterAll(() => {
		for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name];
		for (const [name, value] of Object.entries(environment)) process.env[name] = value;
		if (process.cwd() !== directory) process.chdir(directory);
		runtime.vi?.useRealTimers();
	});
}

registerSharedWorkerSetup();

/** Run longer test files first so workers finish at roughly the same time. */
class LongestFirst extends BaseSequencer {
	override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
		const { cache, config } = this.ctx;
		const ranked = files.map((spec) => {
			const key = `${spec.project.name}:${relative(config.root, spec.moduleId)}`;
			return {
				spec,
				duration: cache.getFileTestResults(key)?.duration,
				size: cache.getFileStats(key)?.size ?? 0,
			};
		});
		ranked.sort((a, b) => {
			if (a.duration !== undefined && b.duration !== undefined) return b.duration - a.duration;
			if (a.duration !== b.duration) return a.duration === undefined ? -1 : 1;
			return b.size - a.size;
		});
		return ranked.map(({ spec }) => spec);
	}
}

const packageTest = (root: string, name: string, aliases: AliasOptions = [], testTimeout?: number) =>
	defineConfig({
		root,
		test: {
			name,
			globals: true,
			environment: "node",
			...(testTimeout === undefined ? {} : { testTimeout }),
			reporters: process.env.GITHUB_ACTIONS ? ["dot", "github-actions"] : ["dot"],
		},
		resolve: { conditions: ["source"], alias: aliases },
		ssr: { resolve: { conditions: ["source"] } },
	});

const packageRoot = (name: string) => fileURLToPath(new URL(`./packages/${name}/`, import.meta.url));
const codingAgentRoot = packageRoot("coding-agent");
const codingAgentIsolatedFiles = isolatedTestFiles(codingAgentRoot, ["**/*.{test,spec}.?(c|m)[jt]s?(x)"]);

export const baseConfig = defineConfig({
	resolve: {
		alias: [
			{ find: /^@earendil-works\/pi-telemetry$/, replacement: workspaceSourcePaths.telemetryIndex },
			{ find: /^@earendil-works\/pi-telemetry\/testing$/, replacement: workspaceSourcePaths.telemetryTesting },
			{ find: /^@earendil-works\/pi-mcp$/, replacement: workspaceSourcePaths.mcpIndex },
			{ find: /^@earendil-works\/pi-mcp\/config-schema$/, replacement: workspaceSourcePaths.mcpConfigSchema },
			{ find: /^@earendil-works\/pi-mcp\/oauth$/, replacement: workspaceSourcePaths.mcpOAuth },
			{ find: /^@earendil-works\/pi-mcp\/testing$/, replacement: workspaceSourcePaths.mcpTesting },
			{ find: /^@earendil-works\/pi-ai$/, replacement: workspaceSourcePaths.aiIndex },
			{ find: /^@earendil-works\/pi-ai\/compat$/, replacement: workspaceSourcePaths.aiCompat },
			{ find: /^@earendil-works\/pi-ai\/models$/, replacement: workspaceSourcePaths.aiModels },
			{ find: /^@earendil-works\/pi-ai\/oauth$/, replacement: workspaceSourcePaths.aiOAuth },
			{
				find: /^@earendil-works\/pi-ai\/utils\/(.+)$/,
				replacement: `${workspaceSourcePaths.aiUtils}/$1.ts`,
			},
			{
				find: /^@earendil-works\/pi-ai\/api\/(.+)$/,
				replacement: `${workspaceSourcePaths.aiApi}/$1.ts`,
			},
			{
				find: /^@earendil-works\/pi-ai\/providers\/(.+)$/,
				replacement: `${workspaceSourcePaths.aiProviders}/$1.ts`,
			},
			{ find: /^@earendil-works\/pi-agent-core$/, replacement: workspaceSourcePaths.agentIndex },
			{ find: /^@earendil-works\/pi-codemode$/, replacement: workspaceSourcePaths.codemodeIndex },
			{ find: /^@earendil-works\/pi-codemode\/declarations$/, replacement: workspaceSourcePaths.codemodeDeclarations },
			{ find: /^@earendil-works\/pi-codemode\/discovery$/, replacement: workspaceSourcePaths.codemodeDiscovery },
			{ find: /^@earendil-works\/pi-codemode\/source$/, replacement: workspaceSourcePaths.codemodeSource },
			{ find: /^@earendil-works\/pi-tui$/, replacement: workspaceSourcePaths.tuiIndex },
		],
	},
});

export const codingAgentSharedConfig = mergeConfig(
	baseConfig,
	defineConfig({
		root: codingAgentRoot,
		test: {
			name: "@earendil-works/pi-coding-agent",
			sequence: { sequencer: BaseSequencer },
			globals: true,
			environment: "node",
			testTimeout: 30000,
			// Tests run offline by default; opt in with allowNetwork() from test/test-network-env.ts.
			env: { PI_OFFLINE: "1" },
			unstubEnvs: true,
			unstubGlobals: true,
			restoreMocks: true,
			reporters: process.env.GITHUB_ACTIONS ? ["dot", "github-actions"] : ["dot"],
			silent: "passed-only",
			server: {
				deps: {
					external: [/@silvia-odwyer\/photon-node/],
				},
			},
		},
		resolve: {
			alias: [
				{ find: /^@mariozechner\/pi-ai$/, replacement: workspaceSourcePaths.aiIndex },
				{ find: /^@mariozechner\/pi-ai\/oauth$/, replacement: workspaceSourcePaths.aiOAuth },
				{ find: /^@mariozechner\/pi-agent-core$/, replacement: workspaceSourcePaths.agentIndex },
				{ find: /^@mariozechner\/pi-tui$/, replacement: workspaceSourcePaths.tuiIndex },
			],
		},
	}),
);

export const codingAgentConfig = mergeConfig(
	codingAgentSharedConfig,
	defineConfig({
		test: {
			isolate: false,
			exclude: [...configDefaults.exclude, ...codingAgentIsolatedFiles],
			setupFiles: [SHARED_WORKER_SETUP],
		},
	}),
);

export const codingAgentIsolatedConfig = mergeConfig(
	codingAgentSharedConfig,
	defineConfig({ test: { name: "pi-coding-agent-isolated", include: codingAgentIsolatedFiles, isolate: true } }),
);

export default defineConfig({
	test: {
		sequence: { sequencer: LongestFirst },
		reporters: process.env.GITHUB_ACTIONS
			? ["dot", ["github-actions", { onWritePath: (path: string) => relative(process.cwd(), path) }]]
			: ["dot"],
		silent: "passed-only",
		maxWorkers: Math.max(2, Math.round(availableParallelism() * 0.75)),
		projects: [
			packageTest(packageRoot("agent"), "@earendil-works/pi-agent-core", [
				{ find: /^@earendil-works\/pi-telemetry$/, replacement: workspaceSourcePaths.telemetryIndex },
				{ find: /^@earendil-works\/pi-agent-core$/, replacement: workspaceSourcePaths.agentIndex },
				{ find: /^@earendil-works\/pi-ai$/, replacement: workspaceSourcePaths.aiIndex },
				{ find: /^@earendil-works\/pi-ai\/compat$/, replacement: workspaceSourcePaths.aiCompat },
			], 30000),
			packageTest(packageRoot("ai"), "@earendil-works/pi-ai", [
				{ find: /^@earendil-works\/pi-telemetry$/, replacement: workspaceSourcePaths.telemetryIndex },
			], 30000),
			packageTest(packageRoot("codemode"), "@earendil-works/pi-codemode"),
			codingAgentConfig,
			codingAgentIsolatedConfig,
			packageTest(packageRoot("mcp"), "@earendil-works/pi-mcp"),
			packageTest(packageRoot("schema"), "@earendil-works/pi-schema"),
			packageTest(packageRoot("telemetry"), "@earendil-works/pi-telemetry"),
		],
	},
});
