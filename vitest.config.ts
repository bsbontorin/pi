import { availableParallelism } from "node:os";
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import type { AliasOptions } from "vite";
import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { workspaceSourcePaths } from "./vitest.base.ts";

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
			packageRoot("coding-agent"),
			fileURLToPath(new URL("./packages/coding-agent/vitest.isolated.config.ts", import.meta.url)),
			packageTest(packageRoot("mcp"), "@earendil-works/pi-mcp"),
			packageTest(packageRoot("schema"), "@earendil-works/pi-schema"),
			packageTest(packageRoot("telemetry"), "@earendil-works/pi-telemetry"),
		],
	},
});
