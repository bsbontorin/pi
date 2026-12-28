import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { exportFromFile } from "../src/core/export-html/index.ts";
import { CURRENT_SESSION_VERSION, type SessionHeader } from "../src/core/session-manager.ts";

const sourceTemplateDir = resolve("packages/coding-agent/src/core/export-html");
const distIndexPath = resolve("packages/coding-agent/dist/core/export-html/index.js");
const assetPaths = [
	"template.html",
	"template.css",
	"vendor/marked.min.js",
	"vendor/marked-cjk-friendly.min.js",
	"vendor/highlight.min.js",
];
const generatedMarker = "/* pi-export-html-viewer-output:v1 */";

function copyAssets(targetDir: string, sourceDir: string): void {
	for (const assetPath of assetPaths) {
		const targetPath = join(targetDir, assetPath);
		mkdirSync(join(targetPath, ".."), { recursive: true });
		copyFileSync(join(sourceDir, assetPath), targetPath);
	}
}

function createSession(directory: string): string {
	const sessionPath = join(directory, "session.jsonl");
	const header = {
		type: "session",
		version: CURRENT_SESSION_VERSION,
		id: "export-html-runtime-test",
		timestamp: new Date(0).toISOString(),
		cwd: directory,
	} satisfies SessionHeader;
	writeFileSync(sessionPath, `${JSON.stringify(header)}\n`);
	return sessionPath;
}

function createPackage(directory: string, kind: "source" | "dist"): string {
	const packageDir = join(directory, kind);
	const templateDir = join(packageDir, kind === "source" ? "src" : "dist", "core", "export-html");
	mkdirSync(templateDir, { recursive: true });
	copyAssets(templateDir, sourceTemplateDir);
	writeFileSync(join(packageDir, "package.json"), JSON.stringify({ type: "module" }));
	if (kind === "source") {
		const source = readFileSync(join(sourceTemplateDir, "template.ts"), "utf8");
		writeFileSync(
			join(templateDir, "template.ts"),
			`${source}\nglobalThis["piExportHtmlUnsafeInput"] = "</script>";\n`,
		);
	}
	return packageDir;
}

const runDistExport = (packageDir: string, sessionPath: string, outputPath: string) => {
	const scriptPath = join(packageDir, "run-export.mjs");
	writeFileSync(
		scriptPath,
		`import { exportFromFile } from ${JSON.stringify(pathToFileURL(distIndexPath).href)};\nawait exportFromFile(${JSON.stringify(sessionPath)}, ${JSON.stringify(outputPath)});\n`,
	);
	return spawnSync(process.execPath, [scriptPath], {
		env: { ...process.env, PI_PACKAGE_DIR: packageDir },
		encoding: "utf8",
	});
};

describe("HTML export runtime template selection", () => {
	let tempDir: string;

	beforeAll(() => {
		tempDir = mkdtempSync(join(tmpdir(), "pi-export-runtime-"));
	});

	afterAll(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("builds template.ts in source without consulting a legacy template.js", async () => {
		const packageDir = createPackage(tempDir, "source");
		const sessionPath = createSession(tempDir);
		vi.stubEnv("PI_PACKAGE_DIR", packageDir);

		const outputPath = await exportFromFile(sessionPath, join(tempDir, "source.html"));
		const html = readFileSync(outputPath, "utf8");

		expect(html).toContain(generatedMarker);
		const viewerStart = html.indexOf(generatedMarker);
		const viewerEnd = html.indexOf("</script>", viewerStart);
		const embeddedViewer = html.slice(viewerStart, viewerEnd);
		expect(embeddedViewer).not.toContain("</script>");
		expect(embeddedViewer).toContain("<\\/script>");
	});

	it("reads only dist/template.js for a built package with src and dist present", () => {
		const packageDir = join(tempDir, "workspace");
		const distDir = join(packageDir, "dist", "core", "export-html");
		mkdirSync(distDir, { recursive: true });
		copyAssets(distDir, sourceTemplateDir);
		copyFileSync(
			join(resolve("packages/coding-agent/dist/core/export-html"), "template.js"),
			join(distDir, "template.js"),
		);
		mkdirSync(join(packageDir, "src", "core", "export-html"), { recursive: true });
		writeFileSync(
			join(packageDir, "src", "core", "export-html", "template.ts"),
			"throw new Error('source was selected');\n",
		);
		writeFileSync(join(packageDir, "package.json"), JSON.stringify({ type: "module" }));

		const sessionPath = createSession(tempDir);
		const result = runDistExport(packageDir, sessionPath, join(tempDir, "dist.html"));
		expect(result.status, result.stderr).toBe(0);
		expect(readFileSync(join(tempDir, "dist.html"), "utf8")).toContain(generatedMarker);
	});

	it("supports PI_PACKAGE_DIR pointing to a package containing only dist", () => {
		const packageDir = createPackage(tempDir, "dist");
		copyFileSync(
			join(resolve("packages/coding-agent/dist/core/export-html"), "template.js"),
			join(packageDir, "dist/core/export-html/template.js"),
		);
		const sessionPath = createSession(tempDir);
		const result = runDistExport(packageDir, sessionPath, join(tempDir, "explicit-dist.html"));
		expect(result.status, result.stderr).toBe(0);
		expect(readFileSync(join(tempDir, "explicit-dist.html"), "utf8")).toContain(generatedMarker);
	});

	it("rejects a missing or unsafe built viewer instead of falling back", () => {
		const packageDir = createPackage(tempDir, "dist");
		const templatePath = join(packageDir, "dist/core/export-html/template.js");
		const sessionPath = createSession(tempDir);
		rmSync(join(packageDir, "dist/core/export-html/template.js"), { force: true });
		const missing = runDistExport(packageDir, sessionPath, join(tempDir, "missing.html"));
		expect(missing.status).not.toBe(0);
		expect(missing.stderr).toContain("Built HTML viewer is missing");

		writeFileSync(templatePath, `${generatedMarker}\nconst unsafe = "</script>";\n`);
		const unsafe = runDistExport(packageDir, sessionPath, join(tempDir, "unsafe.html"));
		expect(unsafe.status).not.toBe(0);
		expect(unsafe.stderr).toContain("contains an unescaped script terminator");
	});
});
