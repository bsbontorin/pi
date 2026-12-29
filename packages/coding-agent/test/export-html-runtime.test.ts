import { spawnSync } from "node:child_process";
import {
	accessSync,
	chmodSync,
	constants,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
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

function sanitizePath(path: string): string {
	const relativePath = relative(process.cwd(), path);
	if (relativePath && !relativePath.startsWith("..") && !isAbsolute(relativePath)) return relativePath;
	return `<outside-cwd>/${basename(path)}`;
}

function errorCode(error: unknown): string {
	if (error && typeof error === "object" && "code" in error && typeof error.code === "string") return error.code;
	return "unknown";
}

function metadata(path: string): string {
	try {
		const stat = statSync(path);
		return `mode=${(stat.mode & 0o7777).toString(8).padStart(4, "0")} uid=${stat.uid} gid=${stat.gid}`;
	} catch (error) {
		return `stat=error:${errorCode(error)}`;
	}
}

function accessResult(path: string, mode: number): string {
	try {
		accessSync(path, mode);
		return "access=ok";
	} catch (error) {
		return `access=denied errno=${errorCode(error)}`;
	}
}

function pathReport(label: string, path: string, mode: number): string {
	return `${label}=${sanitizePath(path)} ${metadata(path)} ${accessResult(path, mode)}`;
}

function parentReports(path: string): string[] {
	const reports: string[] = [];
	let current = dirname(path);
	for (;;) {
		reports.push(pathReport("parent", current, constants.W_OK | constants.X_OK));
		try {
			statSync(current);
			return reports;
		} catch {
			const next = dirname(current);
			if (next === current) return reports;
			current = next;
		}
	}
}

function reportCopyPermissionFailure(sourcePath: string, targetPath: string, error: unknown): void {
	console.error(
		[
			"[export-html-runtime]",
			"operation=copyFileSync",
			`errno=${errorCode(error)}`,
			pathReport("source", sourcePath, constants.R_OK),
			pathReport("destination", targetPath, constants.W_OK),
			...parentReports(targetPath),
		].join(" "),
	);
}

function copyAsset(sourcePath: string, targetPath: string): void {
	try {
		copyFileSync(sourcePath, targetPath);
	} catch (error) {
		if (errorCode(error) === "EACCES") {
			try {
				reportCopyPermissionFailure(sourcePath, targetPath, error);
			} catch {
				// Diagnostics must never replace the original copy error.
			}
		}
		throw error;
	}
}

function copyAssets(targetDir: string, sourceDir: string): void {
	for (const assetPath of assetPaths) {
		const targetPath = join(targetDir, assetPath);
		mkdirSync(join(targetPath, ".."), { recursive: true });
		copyAsset(join(sourceDir, assetPath), targetPath);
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

	it("reports sanitized permission evidence and preserves the original EACCES", ({ skip }) => {
		const sourcePath = join(tempDir, "permission-source.txt");
		const deniedDir = join(tempDir, "permission-denied");
		const targetPath = join(deniedDir, "template.html");
		writeFileSync(sourcePath, "sensitive source content");
		mkdirSync(deniedDir, { recursive: true });
		chmodSync(deniedDir, 0o555);
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

		try {
			let caught: unknown;
			try {
				copyAsset(sourcePath, targetPath);
			} catch (error) {
				caught = error;
			}

			if (caught === undefined) {
				skip("copyFileSync wrote to mode 0555; rerun without DAC_OVERRIDE/DAC_READ_SEARCH");
				return;
			}

			expect(caught).toMatchObject({ code: "EACCES" });
			expect(caught).toBeInstanceOf(Error);
			expect((caught as Error).stack).toContain("copyAsset");
			const report = errorSpy.mock.calls.map(([message]) => String(message)).join("\n");
			expect(report).toContain("operation=copyFileSync errno=EACCES");
			expect(report).toContain("source=");
			expect(report).toContain("destination=");
			expect(report).toContain("parent=");
			expect(report).toMatch(/mode=0555 uid=\d+ gid=\d+/);
			expect(report).not.toContain("sensitive source content");
		} finally {
			chmodSync(deniedDir, 0o755);
			errorSpy.mockRestore();
		}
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
