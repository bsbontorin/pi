import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { exportFromFile } from "../src/core/export-html/index.ts";
import { CURRENT_SESSION_VERSION, type SessionHeader } from "../src/core/session-manager.ts";
import {
	copyAssetWithDiagnostic,
	enrichPermissionErrorForTest,
	permissionEvidenceForTest,
} from "./fixtures/export-html-permission.ts";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));
const sourceTemplateDir = join(packageRoot, "src/core/export-html");
const distTemplateDir = join(packageRoot, "dist/core/export-html");
const distIndexPath = join(distTemplateDir, "index.js");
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
		copyAssetWithDiagnostic(join(sourceDir, assetPath), targetPath);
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
	const packageDir = mkdtempSync(join(directory, `${kind}-package-`));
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

function canReproduceEacces(): boolean {
	const root = mkdtempSync(join(tmpdir(), "pi-export-eacces-probe-"));
	const source = join(root, "source");
	const denied = join(root, "denied");
	const target = join(denied, "target");
	writeFileSync(source, "probe");
	mkdirSync(denied);
	chmodSync(denied, 0o555);
	try {
		copyFileSync(source, target);
		return false;
	} catch (error) {
		return Boolean(error && typeof error === "object" && "code" in error && error.code === "EACCES");
	} finally {
		chmodSync(denied, 0o755);
		rmSync(root, { recursive: true, force: true });
	}
}

describe("HTML export runtime template selection", () => {
	let tempDir: string;

	beforeAll(() => {
		tempDir = mkdtempSync(join(tmpdir(), "pi-export-runtime-"));
	});

	afterAll(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("reports fixed permission evidence and preserves the original EACCES", ({ skip }) => {
		if (!canReproduceEacces()) {
			skip("copyFileSync can write mode 0555 in this root/DAC-bypass namespace");
			return;
		}

		const sourcePath = join(tempDir, "permission-source.txt");
		const deniedDir = join(tempDir, "permission-denied");
		const targetPath = join(deniedDir, "template.html");
		writeFileSync(sourcePath, "sensitive source content");
		mkdirSync(deniedDir, { recursive: true });
		chmodSync(deniedDir, 0o555);
		const loggerSpy = vi.spyOn(console, "error").mockImplementation(() => {
			throw new Error("logger failed");
		});
		try {
			let original: unknown;
			let caught: unknown;
			try {
				copyAssetWithDiagnostic(sourcePath, targetPath);
			} catch (error) {
				original = error;
				caught = error;
			}

			expect(caught).toBe(original);
			expect(original).toBeInstanceOf(Error);
			expect(original).toMatchObject({ code: "EACCES" });
			expect((original as Error).message).toContain("operation=copyFileSync");
			expect((original as Error).message).toContain("source mode=");
			expect((original as Error).message).toContain("destination mode=");
			expect((original as Error).message).toContain("source_parent mode=");
			expect((original as Error).message).toContain("destination_parent mode=");
			expect((original as Error).message).not.toContain("sensitive source content");
			expect((original as Error).message).not.toContain(sourcePath);
			expect((original as Error).message).not.toContain(targetPath);
		} finally {
			chmodSync(deniedDir, 0o755);
			loggerSpy.mockRestore();
		}
	});

	it("emits fixed permission evidence in a GitHub annotation for a real failed test", ({ skip }) => {
		if (!canReproduceEacces()) {
			skip("copyFileSync can write mode 0555 in this root/DAC-bypass namespace");
			return;
		}

		const fixtureRoot = mkdtempSync(join(tmpdir(), "pi-export-html-reporter-"));
		const fixturePath = join(fixtureRoot, "export-html-eacces.test.ts");
		const markerPath = join(fixtureRoot, "executed.marker");
		const helperUrl = pathToFileURL(join(packageRoot, "test/fixtures/export-html-permission.ts")).href;
		const sourceName =
			"source\n::error file=synthetic:: https-token.example-secret C:\\Windows\\secret-control secret-value";
		const targetName =
			"destination\r\n::error title=synthetic:: https-token.example-other D:\\Windows\\other secret-target";
		mkdirSync(join(fixtureRoot, "node_modules"));
		symlinkSync(join(repositoryRoot, "node_modules/vitest"), join(fixtureRoot, "node_modules", "vitest"), "dir");
		const configPath = join(fixtureRoot, "vitest.config.ts");
		const configUrl = pathToFileURL(join(repositoryRoot, "vitest.config.ts")).href;
		writeFileSync(
			configPath,
			[
				`import { codingAgentSharedConfig as baseConfig } from ${JSON.stringify(configUrl)};`,
				`export default { ...baseConfig, root: ${JSON.stringify(fixtureRoot)}, test: { ...baseConfig.test, include: ["**/*.test.ts"] } };`,
			].join("\n"),
		);
		writeFileSync(
			fixturePath,
			[
				`import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";`,
				`import { join } from "node:path";`,
				`import { tmpdir } from "node:os";`,
				`import { it } from "vitest";`,
				`import { copyAssetWithDiagnostic } from ${JSON.stringify(helperUrl)};`,
				`it("fails with fixed EACCES evidence", () => {`,
				`  const root = mkdtempSync(join(tmpdir(), "pi-export-eacces-fixture-"));`,
				`  const source = join(root, ${JSON.stringify(sourceName)});`,
				`  const denied = join(root, "denied");`,
				`  const target = join(denied, ${JSON.stringify(targetName)});`,
				`  writeFileSync(source, "fixture secret content");`,
				`  mkdirSync(denied);`,
				`  chmodSync(denied, 0o555);`,
				`  try { copyAssetWithDiagnostic(source, target); } finally { writeFileSync(${JSON.stringify(markerPath)}, "fixture-executed"); chmodSync(denied, 0o755); rmSync(root, { recursive: true, force: true }); }`,
				`  throw new Error("expected copyFileSync to fail with EACCES");`,
				`});`,
			].join("\n"),
		);

		try {
			const result = spawnSync(
				process.execPath,
				[join(repositoryRoot, "node_modules/vitest/vitest.mjs"), "run", fixturePath, "--config", configPath],
				{
					env: { ...process.env, GITHUB_ACTIONS: "true" },
					encoding: "utf8",
				},
			);
			const output = `${result.stdout}\n${result.stderr}`;
			const annotation = output.split(/\r?\n/).find((line) => line.startsWith("::error "));
			expect(result.status).not.toBe(0);
			expect(annotation).toBeDefined();
			expect(annotation).toContain("operation=copyFileSync");
			expect(annotation).toContain("source mode=");
			expect(annotation).toContain("destination mode=");
			expect(annotation).not.toContain("token.example");
			expect(annotation).not.toContain("Windows");
			expect(annotation).not.toContain("synthetic");
			expect(annotation).not.toContain("secret-value");
			expect(annotation).not.toContain("secret-target");
			expect(annotation).not.toContain("fixture secret content");
			expect(readFileSync(markerPath, "utf8")).toBe("fixture-executed");
			expect(output).not.toContain("No test files found");
		} finally {
			rmSync(fixtureRoot, { recursive: true, force: true });
		}
	});

	it("preserves identity and cause while sanitizing the display error", () => {
		const cause = new Error("cause secret https://token.example/cause");
		const original = Object.assign(new Error("external\n::error https://token.example C:\\Windows\\secret"), {
			code: "EACCES",
			errno: -13,
			cause,
			path: "external path",
			dest: "external destination",
		});
		const enriched = enrichPermissionErrorForTest(
			original,
			"external\n::error source https://token.example C:\\Windows\\source",
			"external\r\n::error destination https://token.example C:\\Windows\\destination",
		);

		const enrichedDetails = enriched as Error & {
			code?: unknown;
			path?: unknown;
			dest?: unknown;
		};
		expect(enriched).toBe(original);
		expect(enriched.cause).toBe(cause);
		expect(enrichedDetails.code).toBe("EACCES");
		expect(enriched.message).toContain("operation=copyFileSync");
		expect(enriched.message).not.toContain("token.example");
		expect(enriched.message).not.toContain("Windows");
		expect(enriched.message).not.toContain("external");
		expect(enriched.stack).not.toContain("token.example");
		expect(enriched.stack).not.toContain("Windows");
		expect(enrichedDetails.path).toBe("source");
		expect(enrichedDetails.dest).toBe("destination");
	});

	it("preserves successful copies and non-EACCES failures", () => {
		const sourcePath = join(tempDir, "success-source");
		const targetPath = join(tempDir, "success-target");
		writeFileSync(sourcePath, "success");
		copyAssetWithDiagnostic(sourcePath, targetPath);
		expect(readFileSync(targetPath, "utf8")).toBe("success");

		let original: unknown;
		try {
			copyAssetWithDiagnostic(join(tempDir, "missing-source"), join(tempDir, "missing-target"));
		} catch (error) {
			original = error;
		}
		expect(original).toMatchObject({ code: "ENOENT" });
		expect((original as Error).message).not.toContain("operation=copyFileSync");
	});

	it("falls back to fixed evidence when filesystem probes fail", () => {
		const report = permissionEvidenceForTest(
			"/tmp/source.txt",
			"/tmp/target/template.html",
			{ code: "not-safe", errno: -13 },
			{
				stat: () => {
					throw Object.assign(new Error("stat secret"), { code: "not-safe" });
				},
				access: () => {
					throw Object.assign(new Error("access secret"), { code: "not-safe" });
				},
			},
		);

		expect(report).toContain("source mode=0 uid=0 gid=0 access=denied errno=other");
		expect(report).toContain("destination mode=0 uid=0 gid=0 access=denied errno=other");
		expect(report).toContain("source_parent");
		expect(report).toContain("destination_parent");
		expect(report).not.toContain("stat secret");
		expect(report).not.toContain("access secret");
	});

	it("creates independent package fixtures for repeated calls", () => {
		const first = createPackage(tempDir, "dist");
		const second = createPackage(tempDir, "dist");

		expect(first).not.toBe(second);
		const tempPrefix = join(tempDir, "");
		expect(first.startsWith(tempPrefix)).toBe(true);
		expect(second.startsWith(tempPrefix)).toBe(true);
		expect(readFileSync(join(first, "dist/core/export-html/template.html"), "utf8")).toContain("<");
		expect(readFileSync(join(second, "dist/core/export-html/template.html"), "utf8")).toContain("<");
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
		const packageDir = mkdtempSync(join(tempDir, "workspace-package-"));
		const distDir = join(packageDir, "dist", "core", "export-html");
		mkdirSync(distDir, { recursive: true });
		copyAssets(distDir, sourceTemplateDir);
		copyFileSync(join(distTemplateDir, "template.js"), join(distDir, "template.js"));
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
		copyFileSync(join(distTemplateDir, "template.js"), join(packageDir, "dist/core/export-html/template.js"));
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
