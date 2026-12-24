import { availableParallelism } from "node:os";
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import { defineConfig } from "vitest/config";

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

export default defineConfig({
	test: {
		sequence: { sequencer: LongestFirst },
		reporters: process.env.GITHUB_ACTIONS
			? ["dot", ["github-actions", { onWritePath: (path: string) => relative(process.cwd(), path) }]]
			: ["dot"],
		silent: "passed-only",
		maxWorkers: Math.max(2, Math.round(availableParallelism() * 0.75)),
		projects: [
			"packages/agent",
			"packages/ai",
			"packages/codemode",
			"packages/coding-agent",
			"packages/coding-agent/vitest.isolated.config.ts",
			"packages/mcp",
			"packages/schema",
			"packages/telemetry",
		],
	},
});
