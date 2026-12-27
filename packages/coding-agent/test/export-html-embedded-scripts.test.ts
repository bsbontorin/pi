import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportFromFile } from "../src/core/export-html/index.ts";
import { CURRENT_SESSION_VERSION, type SessionHeader } from "../src/core/session-manager.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const templateDir = new URL("../src/core/export-html/", import.meta.url);
const readTemplateFile = (path: string) => readFileSync(new URL(path, templateDir), "utf-8");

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
	let html: string;

	beforeAll(async () => {
		initTheme("dark");
		tempDir = mkdtempSync(join(tmpdir(), "pi-export-scripts-"));
		const header = {
			type: "session",
			version: CURRENT_SESSION_VERSION,
			id: "embedded-scripts-test",
			timestamp: new Date(0).toISOString(),
			cwd: tempDir,
		} satisfies SessionHeader;
		const sessionPath = join(tempDir, "session.jsonl");
		writeFileSync(sessionPath, `${JSON.stringify(header)}\n`);
		html = readFileSync(await exportFromFile(sessionPath, join(tempDir, "out.html")), "utf8");
	});

	afterAll(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("keeps the dollar sign in the header cost", () => {
		expect(html).toContain("$${totalCost.toFixed(3)}");
	});

	it.each(["template.js", "vendor/marked.min.js", "vendor/marked-cjk-friendly.min.js", "vendor/highlight.min.js"])(
		"embeds %s unchanged",
		(path) => {
			expect(html).toContain(readTemplateFile(path));
		},
	);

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
		expect(readTemplateFile("template.js")).toContain(applicationMarker);
		expect(html).toContain(applicationMarker);

		expect(positions[0]).toBeLessThan(positions[1]);
		expect(positions[1]).toBeLessThan(positions[2]);
		expect(positions[2]).toBeLessThan(html.indexOf(applicationMarker));
	});
});
