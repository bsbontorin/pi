import { lstatSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const GENERATED_OUTPUT_MARKER = "/* pi-export-html-viewer-output:v1 */";

export const DEFAULT_INPUT_PATH = resolve(repositoryRoot, "packages/coding-agent/src/core/export-html/template.ts");
export const DEFAULT_OUTPUT_PATH = resolve(repositoryRoot, "packages/coding-agent/dist/core/export-html/template.js");

export interface ExportHtmlViewerBuildOptions {
	inputPath: string;
	outputPath: string;
}

function getFileIdentity(path: string): { realPath: string; dev: number; ino: number } | undefined {
	try {
		const stats = statSync(path);
		return { dev: stats.dev, ino: stats.ino, realPath: realpathSync(path) };
	} catch (error: unknown) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
		throw error;
	}
}

function assertOutputPathIsSafe(outputPath: string): void {
	try {
		if (!lstatSync(outputPath).isFile()) {
			throw new Error(`HTML viewer output must be a regular file or absent; previous output remains: ${outputPath}`);
		}
	} catch (error: unknown) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
		throw error;
	}
}

function formatBuildError(error: unknown): string {
	if (error instanceof Error && error.message !== "Build failed") {
		return error.message;
	}

	if (typeof error === "object" && error !== null && "errors" in error) {
		const errors = error.errors;
		if (Array.isArray(errors)) {
			const messages = errors.flatMap((entry: unknown) => {
				if (typeof entry !== "object" || entry === null || !("text" in entry)) return [];
				const text = entry.text;
				return typeof text === "string" ? [text] : [];
			});
			if (messages.length > 0) return messages.join("\n");
		}
	}

	return String(error);
}

function assertInputAndOutputAreDistinct(inputPath: string, outputPath: string): void {
	const inputIdentity = getFileIdentity(inputPath);
	if (!inputIdentity) {
		throw new Error(
			`HTML viewer entry does not exist: ${inputPath}; previous output remains unchanged and may be stale; pipeline must stop`,
		);
	}
	if (inputPath === outputPath) {
		throw new Error(`HTML viewer input and output must be different files: ${inputPath}`);
	}

	assertOutputPathIsSafe(outputPath);
	const outputIdentity = getFileIdentity(outputPath);
	if (
		outputIdentity &&
		(inputIdentity.realPath === outputIdentity.realPath ||
			(inputIdentity.dev === outputIdentity.dev && inputIdentity.ino === outputIdentity.ino))
	) {
		throw new Error(`HTML viewer input and output refer to the same file: ${inputPath}`);
	}
}

export async function buildExportHtmlViewer({ inputPath, outputPath }: ExportHtmlViewerBuildOptions): Promise<void> {
	const resolvedInputPath = resolve(inputPath);
	const resolvedOutputPath = resolve(outputPath);
	assertInputAndOutputAreDistinct(resolvedInputPath, resolvedOutputPath);

	let temporaryDirectory: string | undefined;
	try {
		temporaryDirectory = mkdtempSync(join(dirname(resolvedOutputPath), ".pi-export-html-viewer-"));
		const temporaryOutputPath = join(temporaryDirectory, "viewer.js");
		await build({
			absWorkingDir: repositoryRoot,
			banner: { js: GENERATED_OUTPUT_MARKER },
			bundle: true,
			entryPoints: [resolvedInputPath],
			format: "iife",
			logLevel: "silent",
			outfile: temporaryOutputPath,
			platform: "browser",
			sourcemap: false,
			target: "es2022",
			write: true,
		});
		assertInputAndOutputAreDistinct(resolvedInputPath, resolvedOutputPath);
		renameSync(temporaryOutputPath, resolvedOutputPath);
	} catch (error: unknown) {
		const message = `Failed to build HTML viewer ${resolvedInputPath}: ${formatBuildError(error)}; previous output remains unchanged and may be stale; pipeline must stop`;
		throw new Error(message, { cause: error });
	} finally {
		if (temporaryDirectory) rmSync(temporaryDirectory, { force: true, recursive: true });
	}
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	if (args.length !== 0 && args.length !== 2) {
		throw new Error("Usage: node scripts/build-export-html-viewer.ts [<input.ts> <output.js>]");
	}

	await buildExportHtmlViewer({
		inputPath: args[0] ?? DEFAULT_INPUT_PATH,
		outputPath: args[1] ?? DEFAULT_OUTPUT_PATH,
	});
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
	main().catch((error: unknown) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	});
}
