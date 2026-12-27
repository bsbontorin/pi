import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const bundlerRelativePath = "scripts/build-coding-agent-bundle.ts";
const bundler = join(root, bundlerRelativePath);

function run(command: string, args: string[], cwd: string) {
	return spawnSync(command, args, {
		cwd,
		encoding: "utf8",
		env: { ...process.env, CI: "1" },
		maxBuffer: 32 * 1024 * 1024,
		timeout: 10 * 60 * 1000,
	});
}

function assertSucceeded(result: ReturnType<typeof run>, command: string): void {
	assert.equal(result.error, undefined, `${command} could not start: ${result.error?.message}`);
	assert.equal(result.status, 0, `${command} failed\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
}

function linkEsbuild(destination: string): void {
	mkdirSync(join(destination, "node_modules"), { recursive: true });
	symlinkSync(join(root, "node_modules/esbuild"), join(destination, "node_modules/esbuild"));
}

function writeFixtureFiles(destination: string): void {
	const files: Record<string, string> = {
		"packages/ai/src/auth/oauth/load.ts": "",
		"packages/ai/dist/api/bedrock-converse-stream.js":
			'export { marker } from "./bedrock-converse-stream.lazy.js";\n',
		"packages/ai/dist/api/bedrock-converse-stream.lazy.js": 'export const marker = "fixture-bedrock";\n',
		"packages/ai/dist/auth/oauth/load.js": 'export const marker = "fixture-oauth-loader";\n',
		"packages/coding-agent/dist/cli.js": `
import { marker as configMarker } from "./config.js";
import { marker as imageResizeMarker } from "./utils/image-resize.js";
import { marker as bedrockMarker } from "../../ai/dist/api/bedrock-converse-stream.lazy.js";
import { marker as oauthLoaderMarker } from "../../ai/dist/auth/oauth/load.js";
export const marker = ["fixture-cli", configMarker, imageResizeMarker, bedrockMarker, oauthLoaderMarker];
`,
		"packages/coding-agent/dist/index.js": 'export const marker = "fixture-index";\n',
		"packages/coding-agent/dist/rpc-entry.js": 'export const marker = "fixture-rpc";\n',
		"packages/coding-agent/dist/config.js": 'export const marker = "fixture-config";\n',
		"packages/coding-agent/dist/utils/image-resize.js": 'export const marker = "fixture-image-resize";\n',
		"packages/coding-agent/dist/utils/image-resize-worker.js": `import { platform } from "node:os";\nexport const marker = \`fixture-image-worker-\${platform()}\`;\n`,
		"packages/coding-agent/dist/extensions/codemode/worker.js": `import { platform } from "node:os";\nexport const marker = \`fixture-codemode-worker-\${platform()}\`;\n`,
	};
	const providers = [
		"anthropic",
		"github-copilot",
		"google-ai-ultra",
		"kimi-coding",
		"meta",
		"openai-chatgpt",
		"openai-codex",
		"openrouter",
		"radius",
		"xai",
	] as const;
	files["packages/ai/src/auth/oauth/load.ts"] = providers
		.map((provider) => `importOAuthModule("./${provider}.ts");`)
		.join("\n");
	for (const provider of providers) {
		files[`packages/ai/dist/auth/oauth/${provider}.js`] = `export const marker = "fixture-provider-${provider}";\n`;
	}

	for (const [path, contents] of Object.entries(files)) {
		const file = join(destination, path);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, contents);
	}
}

function bundleFiles(bundle: string): string[] {
	const files: string[] = [];
	function visit(directory: string): void {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const path = join(directory, entry.name);
			if (entry.isDirectory()) visit(path);
			else files.push(relative(bundle, path));
		}
	}
	visit(bundle);
	return files.sort();
}

function readBundleFile(bundle: string, name: string): string {
	const file = bundleFiles(bundle).find((path) => basename(path) === name);
	assert.ok(file, `missing ${name}`);
	return readFileSync(join(bundle, file), "utf8");
}

test("bundle reports a missing compiled input before building", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-bundle-input-"));
	try {
		mkdirSync(join(dir, "scripts"));
		cpSync(bundler, join(dir, bundlerRelativePath));
		linkEsbuild(dir);
		const result = run(process.execPath, [join(dir, bundlerRelativePath)], dir);
		assert.notEqual(result.status, 0);
		assert.match(result.stderr, /Bundle input is missing: packages\/coding-agent\/dist\/cli\.js/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("bundle creates providers and workers from a minimal isolated fixture", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi bundle fixture "));
	try {
		assert.equal(existsSync(join(dir, ".git")), false);
		mkdirSync(join(dir, "scripts"), { recursive: true });
		cpSync(bundler, join(dir, bundlerRelativePath));
		linkEsbuild(dir);
		writeFixtureFiles(dir);

		const codingAgentDist = join(dir, "packages/coding-agent/dist");
		const bundle = join(codingAgentDist, "bundle");
		assert.equal(existsSync(bundle), false, "the fixture must not contain a pre-existing bundle");
		const result = run(process.execPath, [join(dir, bundlerRelativePath)], dir);
		assertSucceeded(result, "build-coding-agent-bundle.ts");

		const files = bundleFiles(bundle);
		for (const name of [
			"cli.js",
			"index.js",
			"rpc-entry.js",
			"anthropic.js",
			"bedrock-converse-stream.js",
			"openai-codex.js",
			"image-resize-worker.js",
			"codemode-worker.js",
		]) {
			assert.ok(
				files.some((file) => basename(file) === name),
				`missing generated bundled entry ${name}`,
			);
		}
		assert.match(readBundleFile(bundle, "anthropic.js"), /fixture-provider-anthropic/);
		assert.match(readBundleFile(bundle, "openai-codex.js"), /fixture-provider-openai-codex/);
		assert.match(readBundleFile(bundle, "bedrock-converse-stream.js"), /fixture-bedrock/);
		assert.match(readBundleFile(bundle, "image-resize-worker.js"), /fixture-image-worker/);
		assert.match(readBundleFile(bundle, "codemode-worker.js"), /fixture-codemode-worker/);
		assert.doesNotMatch(readBundleFile(bundle, "codemode-worker.js"), /import\.meta/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
