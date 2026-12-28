import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildExportHtmlViewer, DEFAULT_INPUT_PATH } from "../../../scripts/build-export-html-viewer.ts";
import { exportFromFile } from "../src/core/export-html/index.ts";
import { CURRENT_SESSION_VERSION, type SessionHeader } from "../src/core/session-manager.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const templateDir = new URL("../src/core/export-html/", import.meta.url);
const readTemplateFile = (path: string) => readFileSync(new URL(path, templateDir), "utf-8");
const vendorPaths = ["vendor/marked.min.js", "vendor/marked-cjk-friendly.min.js", "vendor/highlight.min.js"] as const;

const vendorScripts = [
	{
		path: "vendor/marked.min.js",
		marker: "(function(g,f){",
		license: "(MIT License)",
	},
	{
		path: "vendor/marked-cjk-friendly.min.js",
		marker: "(function(){const d=",
		license: "(MIT License)",
	},
	{
		path: "vendor/highlight.min.js",
		marker: "var hljs=function()",
		license: "License: BSD-3-Clause",
	},
] as const;

const readLeadingComment = (source: string): string => {
	const end = source.indexOf("*/");
	expect(end).toBeGreaterThan(-1);
	return source.slice(0, end + 2);
};

// #12608
describe("HTML export embedded scripts", () => {
	let tempDir: string;
	let packageDir: string;
	let html: string;
	let generatedViewer: string;

	beforeAll(async () => {
		initTheme("dark");
		tempDir = mkdtempSync(join(tmpdir(), "pi-export-scripts-"));
		packageDir = mkdtempSync(join(tmpdir(), "pi-export-package-"));
		const exportDir = join(packageDir, "dist", "core", "export-html");
		mkdirSync(join(exportDir, "vendor"), { recursive: true });
		for (const path of ["template.html", "template.css", ...vendorPaths]) {
			writeFileSync(join(exportDir, path), readTemplateFile(path));
		}
		const generatedViewerPath = join(exportDir, "template.js");
		await buildExportHtmlViewer({ inputPath: DEFAULT_INPUT_PATH, outputPath: generatedViewerPath });
		generatedViewer = readFileSync(generatedViewerPath, "utf8");
		expect(generatedViewer).toMatch(/^\/\* pi-export-html-viewer-output:v1 \*\/\n"use strict";\n\(\(\) => \{/);

		const header = {
			type: "session",
			version: CURRENT_SESSION_VERSION,
			id: "embedded-scripts-test",
			timestamp: new Date(0).toISOString(),
			cwd: tempDir,
		} satisfies SessionHeader;
		const sessionPath = join(tempDir, "session.jsonl");
		writeFileSync(sessionPath, `${JSON.stringify(header)}\n`);
		vi.stubEnv("PI_PACKAGE_DIR", packageDir);
		html = readFileSync(await exportFromFile(sessionPath, join(tempDir, "out.html")), "utf8");
	});

	beforeEach(() => {
		vi.stubEnv("PI_PACKAGE_DIR", packageDir);
	});

	afterAll(() => {
		rmSync(tempDir, { recursive: true, force: true });
		rmSync(packageDir, { recursive: true, force: true });
	});

	it("keeps the dollar sign in the header cost", () => {
		expect(html).toContain("$${totalCost.toFixed(3)}");
	});

	it("embeds the exact standalone viewer bundle generated from template.ts", () => {
		const embeddedStart = html.indexOf(generatedViewer);
		expect(embeddedStart).toBeGreaterThan(-1);
		expect(html.slice(embeddedStart, embeddedStart + generatedViewer.length)).toBe(generatedViewer);
		expect(embeddedStart).toBe(html.lastIndexOf(generatedViewer));
		expect(generatedViewer).not.toMatch(/\b(?:import|require)\s*\(/);
		expect(generatedViewer).not.toContain("</script>");
	});

	it.each(vendorPaths)("embeds %s unchanged", (path) => {
		expect(html).toContain(readTemplateFile(path));
	});

	it("embeds licensed vendor scripts in runtime order before the application", () => {
		const positions = vendorScripts.map(({ path, marker, license }) => {
			const source = readTemplateFile(path);
			const header = readLeadingComment(source);

			expect(source).toContain(marker);
			expect(header).toContain(license);
			expect(html).toContain(header);
			expect(html).toContain(marker);
			return html.indexOf(marker);
		});
		const applicationMarker = "const strictStrikethroughRegex =";
		expect(generatedViewer).toContain(applicationMarker);
		expect(html).toContain(applicationMarker);

		expect(positions[0]).toBeLessThan(positions[1]);
		expect(positions[1]).toBeLessThan(positions[2]);
		expect(positions[2]).toBeLessThan(html.indexOf(applicationMarker));
	});

	it("keeps the export self-contained for offline viewing", () => {
		expect(html).not.toMatch(/<script\b[^>]*\bsrc\s*=/i);
		expect(html).not.toMatch(/\b(?:import|require)\s*\(/);
		expect(html).not.toContain("sourceMappingURL");
	});
});
