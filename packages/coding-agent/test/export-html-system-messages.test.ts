import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { getSystemMessageText, renderSystemMessageUpdate, type SystemMessage } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildExportHtmlViewer, DEFAULT_INPUT_PATH } from "../../../scripts/build-export-html-viewer.ts";

interface SystemHelpers {
	getSystemMessageText(message: SystemMessage): string;
	renderSystemMessageUpdate(message: SystemMessage): string;
	isLeadingSystemEntry(entry: { id: string; parentId: string | null }): boolean;
	describeSystemUpdate(message: SystemMessage): string;
}

let generatedViewer: string;
let tempDir: string;

beforeAll(async () => {
	tempDir = mkdtempSync(join(tmpdir(), "pi-export-system-"));
	const generatedViewerPath = join(tempDir, "viewer.js");
	await buildExportHtmlViewer({ inputPath: DEFAULT_INPUT_PATH, outputPath: generatedViewerPath });
	generatedViewer = readFileSync(generatedViewerPath, "utf-8");
});

afterAll(() => {
	rmSync(tempDir, { force: true, recursive: true });
});

function loadSystemHelpers(entries: unknown[]): SystemHelpers {
	const start = generatedViewer.indexOf("function isNonEmptyTextBlock(block)");
	const end = generatedViewer.indexOf("const hasSystemEntries");
	expect(start).toBeGreaterThanOrEqual(0);
	expect(end).toBeGreaterThan(start);
	const context: { entries: unknown[]; helpers?: SystemHelpers } = { entries };
	runInNewContext(
		`const byId = new Map(entries.map(entry => [entry.id, entry]));
		${generatedViewer.slice(start, end)}
		helpers = { getSystemMessageText, renderSystemMessageUpdate, isLeadingSystemEntry, describeSystemUpdate };`,
		context,
	);
	return context.helpers!;
}

const initial: SystemMessage = {
	role: "system",
	content: "You are a helpful assistant.",
	sections: { rules: "<rules>\nbe concise\n</rules>", project_context: "<project_context>\nv1\n</project_context>" },
	toolsAdded: [{ name: "read", description: "Read a file", parameters: { type: "object", properties: {} } as never }],
	timestamp: 1,
};

const update: SystemMessage = {
	role: "system",
	content: [{ type: "text", text: "Extra instructions" }],
	sections: { project_context: "<project_context>\nv2\n</project_context>", rules: null },
	toolsAdded: [
		{ name: "bash", description: "Run a command", parameters: { type: "object", properties: {} } as never },
	],
	toolsRemoved: [{ name: "read" }],
	timestamp: 2,
};

const entries = [
	{ type: "message", id: "s1", parentId: null, message: initial },
	{ type: "message", id: "u1", parentId: "s1", message: { role: "user", content: "hi" } },
	{ type: "message", id: "s2", parentId: "u1", message: update },
];

// Regression tests for #11261: system messages were stored in the export but never rendered.
describe("export HTML system messages", () => {
	it("renders system message text the same way the model receives it", () => {
		const helpers = loadSystemHelpers(entries);
		expect(helpers.getSystemMessageText(initial)).toBe(getSystemMessageText(initial));
		expect(helpers.renderSystemMessageUpdate(update)).toBe(renderSystemMessageUpdate(update));
	});

	it("renders the first system entry on a branch as the prompt and later ones as updates", () => {
		const helpers = loadSystemHelpers(entries);
		expect(helpers.isLeadingSystemEntry(entries[0])).toBe(true);
		expect(helpers.isLeadingSystemEntry(entries[2])).toBe(false);
		expect(helpers.describeSystemUpdate(update)).toBe("instructions, project_context, -rules, tools +bash -read");
	});

	it("treats a compaction snapshot as earlier system state", () => {
		const helpers = loadSystemHelpers([
			{ type: "compaction", id: "c1", parentId: null, systemMessage: initial },
			{ type: "message", id: "s2", parentId: "c1", message: update },
		]);
		expect(helpers.isLeadingSystemEntry({ id: "s2", parentId: "c1" })).toBe(false);
	});

	it("renders system entries in the transcript", () => {
		expect(generatedViewer).toMatch(/if \(msg\.role === ["']system["']\) \{\s*let html = ["']{2};/);
		expect(generatedViewer).toMatch(/renderSystemPromptBlock\(["']System Prompt["'], text\)/);
		expect(generatedViewer).toMatch(/renderToolsList\(["']Available Tools["'], msg\.toolsAdded\)/);
	});
});
