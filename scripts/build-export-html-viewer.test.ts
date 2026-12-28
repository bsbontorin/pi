import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildExportHtmlViewer, DEFAULT_INPUT_PATH } from "./build-export-html-viewer.ts";

interface Viewer {
	render(value: string): string;
}

interface ViewerContext {
	__piViewer?: Viewer;
	fetch: () => never;
	require: () => never;
	globalThis: ViewerContext;
}

function getStderr(error: unknown): string {
	if (typeof error !== "object" || error === null || !("stderr" in error)) return "";
	const stderr = error.stderr;
	return typeof stderr === "string" ? stderr : Buffer.isBuffer(stderr) ? stderr.toString("utf8") : "";
}

function runBuilder(inputPath: string, outputPath: string): void {
	execFileSync(
		process.execPath,
		[fileURLToPath(new URL("./build-export-html-viewer.ts", import.meta.url)), inputPath, outputPath],
		{
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
}

test("builds a local TypeScript entry as a standalone browser IIFE", () => {
	const directory = mkdtempSync(join(tmpdir(), "pi-export-html-viewer-"));
	try {
		const entryPath = join(directory, "entry with spaces.ts");
		const helperPath = join(directory, "helper with spaces.ts");
		const outputPath = join(directory, "viewer with spaces.js");
		writeFileSync(helperPath, 'export const suffix = "ready";\n');
		writeFileSync(
			entryPath,
			'import { suffix } from "./helper with spaces.ts";\n' +
				'const literal = "</script>";\n' +
				"const template = `template: </script>`;\n" +
				"const pattern = /<\\/script>/;\n" +
				`globalThis.__piViewer = { render(value: string) { return \`\${literal}|\${template}|\${pattern.test(value)}|\${suffix}\`; } };\n`,
		);

		runBuilder(entryPath, outputPath);
		const output = readFileSync(outputPath, "utf8");
		assert.match(output, /^\/\* pi-export-html-viewer-output:v1 \*\/\n\(\(\) => \{/);
		assert.doesNotMatch(output, /sourceMappingURL/);
		assert.doesNotMatch(output, /\bimport\s+/);
		assert.doesNotMatch(output, /\brequire\s*\(/);
		assert.equal(output.includes("</script>"), false);

		let fetchCalls = 0;
		let requireCalls = 0;
		const context = {} as ViewerContext;
		context.fetch = () => {
			fetchCalls += 1;
			throw new Error("fetch must not be called");
		};
		context.require = () => {
			requireCalls += 1;
			throw new Error("require must not be called");
		};
		context.globalThis = context;
		vm.runInNewContext(output, context);

		assert.equal(context.__piViewer?.render("</script>"), "</script>|template: </script>|true|ready");
		assert.equal(fetchCalls, 0);
		assert.equal(requireCalls, 0);
		assert.deepEqual(
			readdirSync(directory).filter((name) => name.startsWith(".pi-export-html-viewer-")),
			[],
		);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("preserves strict mode in the real HTML viewer bundle", async () => {
	const directory = mkdtempSync(join(tmpdir(), "pi-export-html-viewer-strict-"));
	try {
		const outputPath = join(directory, "viewer.js");
		await buildExportHtmlViewer({ inputPath: DEFAULT_INPUT_PATH, outputPath });
		const output = readFileSync(outputPath, "utf8");
		const viewerIifeMatch = /\(function\s*\(\)\s*\{/.exec(output);
		const viewerIifeStart = viewerIifeMatch?.index ?? -1;
		assert.ok(viewerIifeStart >= 0);

		const strictDirective = '"use strict";';
		const strictDirectiveEnd = output.indexOf(strictDirective, viewerIifeStart);
		assert.ok(strictDirectiveEnd > viewerIifeStart);

		const viewerPrefix = output.slice(viewerIifeStart, strictDirectiveEnd + strictDirective.length);
		const context: { __strictProbe?: unknown } = {};
		vm.runInNewContext(
			`${viewerPrefix}\nglobalThis.__strictProbe = (function () { return this; })();\n})();`,
			context,
		);
		assert.equal(context.__strictProbe, undefined);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("fails clearly when the entry does not exist", async () => {
	const directory = mkdtempSync(join(tmpdir(), "pi-export-html-viewer-"));
	try {
		await assert.rejects(
			() =>
				buildExportHtmlViewer({
					inputPath: join(directory, "missing.ts"),
					outputPath: join(directory, "viewer.js"),
				}),
			/HTML viewer entry does not exist:.*previous output remains unchanged and may be stale; pipeline must stop/,
		);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("preserves a recognized previous output after a failed build", async () => {
	const directory = mkdtempSync(join(tmpdir(), "pi-export-html-viewer-"));
	try {
		const entryPath = join(directory, "entry.ts");
		const brokenEntryPath = join(directory, "broken-entry.ts");
		const outputPath = join(directory, "viewer.js");
		const untouchedPath = join(directory, "untouched.txt");
		writeFileSync(entryPath, 'globalThis.__piViewer = { render() { return "fresh"; } };\n');
		writeFileSync(brokenEntryPath, 'import "pi-viewer-dependency-that-does-not-exist";\n');
		writeFileSync(outputPath, "OLD_BUNDLE_MUST_NOT_SURVIVE");
		writeFileSync(untouchedPath, "DO_NOT_DELETE");

		await buildExportHtmlViewer({ inputPath: entryPath, outputPath });
		assert.match(readFileSync(outputPath, "utf8"), /^\/\* pi-export-html-viewer-output:v1 \*\//);

		const previousOutput = readFileSync(outputPath, "utf8");
		await assert.rejects(
			() => buildExportHtmlViewer({ inputPath: brokenEntryPath, outputPath }),
			/previous output remains unchanged and may be stale; pipeline must stop/,
		);
		assert.equal(readFileSync(outputPath, "utf8"), previousOutput);
		assert.equal(existsSync(outputPath), true);
		assert.equal(readFileSync(untouchedPath, "utf8"), "DO_NOT_DELETE");
		assert.deepEqual(
			readdirSync(directory).filter((name) => name.startsWith(".pi-export-html-viewer-")),
			[],
		);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("preserves an unrecognized previous output after a failed build", async () => {
	const directory = mkdtempSync(join(tmpdir(), "pi-export-html-viewer-"));
	try {
		const brokenEntryPath = join(directory, "broken-entry.ts");
		const outputPath = join(directory, "viewer.js");
		const oldOutput = "USER_OWNED_OUTPUT";
		writeFileSync(brokenEntryPath, 'import "pi-viewer-dependency-that-does-not-exist";\n');
		writeFileSync(outputPath, oldOutput);

		await assert.rejects(
			() => buildExportHtmlViewer({ inputPath: brokenEntryPath, outputPath }),
			/previous output remains unchanged and may be stale; pipeline must stop/,
		);
		assert.equal(readFileSync(outputPath, "utf8"), oldOutput);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("preserves a symlink output without following or deleting its target", async () => {
	const directory = mkdtempSync(join(tmpdir(), "pi-export-html-viewer-"));
	try {
		const brokenEntryPath = join(directory, "broken-entry.ts");
		const targetPath = join(directory, "target.js");
		const outputPath = join(directory, "viewer.js");
		writeFileSync(brokenEntryPath, 'import "pi-viewer-dependency-that-does-not-exist";\n');
		writeFileSync(targetPath, "USER_OWNED_TARGET");
		symlinkSync(targetPath, outputPath);

		await assert.rejects(
			() => buildExportHtmlViewer({ inputPath: brokenEntryPath, outputPath }),
			/regular file or absent; previous output remains/,
		);
		assert.equal(readlinkSync(outputPath), targetPath);
		assert.equal(readFileSync(targetPath, "utf8"), "USER_OWNED_TARGET");
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("rejects entry and output pointing to the same file without touching the entry", async () => {
	const directory = mkdtempSync(join(tmpdir(), "pi-export-html-viewer-"));
	try {
		const entryPath = join(directory, "entry.ts");
		const originalSource = 'globalThis.__piViewer = { render() { return "source"; } };\n';
		writeFileSync(entryPath, originalSource);

		await assert.rejects(
			() => buildExportHtmlViewer({ inputPath: entryPath, outputPath: entryPath }),
			/input and output must be different files/,
		);
		assert.equal(readFileSync(entryPath, "utf8"), originalSource);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("rejects an input symlink that points to the output file", async () => {
	const directory = mkdtempSync(join(tmpdir(), "pi-export-html-viewer-"));
	try {
		const outputPath = join(directory, "output.js");
		const inputPath = join(directory, "entry.ts");
		const originalSource = 'globalThis.__piViewer = { render() { return "source"; } };\n';
		writeFileSync(outputPath, originalSource);
		symlinkSync(outputPath, inputPath);

		await assert.rejects(
			() => buildExportHtmlViewer({ inputPath, outputPath }),
			/input and output refer to the same file/,
		);
		assert.equal(readFileSync(outputPath, "utf8"), originalSource);
		assert.equal(readlinkSync(inputPath), outputPath);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("rejects hardlinked input and output by device and inode", async () => {
	const directory = mkdtempSync(join(tmpdir(), "pi-export-html-viewer-"));
	try {
		const inputPath = join(directory, "entry.ts");
		const outputPath = join(directory, "output.js");
		const originalSource = 'globalThis.__piViewer = { render() { return "source"; } };\n';
		writeFileSync(inputPath, originalSource);
		linkSync(inputPath, outputPath);

		await assert.rejects(
			() => buildExportHtmlViewer({ inputPath, outputPath }),
			/input and output refer to the same file/,
		);
		assert.equal(readFileSync(inputPath, "utf8"), originalSource);
		assert.equal(readFileSync(outputPath, "utf8"), originalSource);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("keeps a directory output untouched", async () => {
	const directory = mkdtempSync(join(tmpdir(), "pi-export-html-viewer-"));
	try {
		const brokenEntryPath = join(directory, "broken-entry.ts");
		const outputPath = join(directory, "output-directory");
		writeFileSync(brokenEntryPath, 'import "pi-viewer-dependency-that-does-not-exist";\n');
		mkdirSync(outputPath);

		await assert.rejects(
			() => buildExportHtmlViewer({ inputPath: brokenEntryPath, outputPath }),
			/regular file or absent; previous output remains/,
		);
		assert.equal(readdirSync(outputPath).length, 0);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("fails closed for an unresolved import", () => {
	const directory = mkdtempSync(join(tmpdir(), "pi-export-html-viewer-"));
	try {
		const entryPath = join(directory, "entry.ts");
		const outputPath = join(directory, "viewer.js");
		writeFileSync(entryPath, 'import "pi-viewer-dependency-that-does-not-exist";\n');

		assert.throws(
			() => runBuilder(entryPath, outputPath),
			(error: unknown) => {
				const stderr = getStderr(error);
				assert.match(stderr, /Could not resolve/);
				assert.match(stderr, /pi-viewer-dependency-that-does-not-exist/);
				assert.equal(existsSync(outputPath), false);
				return true;
			},
		);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});
