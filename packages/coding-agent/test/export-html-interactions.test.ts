import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Context, createContext, runInContext } from "node:vm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildExportHtmlViewer, DEFAULT_INPUT_PATH } from "../../../scripts/build-export-html-viewer.ts";
import { exportFromFile, exportSessionToHtml } from "../src/core/export-html/index.ts";
import {
	type CompactionEntry,
	CURRENT_SESSION_VERSION,
	type SessionHeader,
	SessionManager,
	type SessionMessageEntry,
} from "../src/core/session-manager.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

interface DownloadRecord {
	blob: Blob;
	filename: string;
}

class FakeClassList {
	private readonly values = new Set<string>();

	constructor(initial = "") {
		for (const value of initial.split(/\s+/).filter(Boolean)) this.values.add(value);
	}

	add(...values: string[]): void {
		for (const value of values) this.values.add(value);
	}

	remove(...values: string[]): void {
		for (const value of values) this.values.delete(value);
	}

	toggle(value: string, force?: boolean): boolean {
		const present = force ?? !this.values.has(value);
		if (present) this.values.add(value);
		else this.values.delete(value);
		return present;
	}

	contains(value: string): boolean {
		return this.values.has(value);
	}

	toString(): string {
		return [...this.values].join(" ");
	}
}

type EventListener = (event: { target: FakeElement; currentTarget: FakeElement; stopPropagation(): void }) => void;

type InlineHandler = (
	this: FakeElement,
	event: { target: FakeElement; currentTarget: FakeElement; stopPropagation(): void },
) => void;

class FakeElement {
	readonly children: FakeElement[] = [];
	readonly listeners = new Map<string, EventListener[]>();
	readonly attributes = new Map<string, string>();
	readonly classList: FakeClassList;
	readonly style: Record<string, string> = {};
	parentElement: FakeElement | null = null;
	textContent = "";
	id = "";
	private _className = "";
	tagName: string;
	dataset: Record<string, string> = {};
	onclick?: InlineHandler;
	href = "";
	download = "";
	scrollTop = 0;
	scrollHeight = 0;
	scrolled = false;
	value = "";
	private inlineHandler?: InlineHandler;
	private html = "";

	private readonly document: FakeDocument;

	constructor(document: FakeDocument, tagName: string) {
		this.document = document;
		this.tagName = tagName.toUpperCase();
		this.classList = new FakeClassList();
	}

	get className(): string {
		return this._className;
	}

	set className(value: string) {
		this._className = value;
		this.classList.remove(...this.classList.toString().split(/\s+/).filter(Boolean));
		this.classList.add(...value.split(/\s+/).filter(Boolean));
	}

	get firstElementChild(): FakeElement | null {
		return this.children[0] ?? null;
	}

	setAttribute(name: string, value: string): void {
		this.attributes.set(name, value);
		if (name === "id") this.id = value;
		if (name === "class") this.className = value;
		if (name === "onclick") this.inlineHandler = this.document.compileInlineHandler(value);
		if (name.startsWith("data-"))
			this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())] = value;
		if (name === "href") this.href = value;
		if (name === "download") this.download = value;
	}

	getAttribute(name: string): string | null {
		return this.attributes.get(name) ?? null;
	}

	appendChild<T extends FakeElement>(child: T): T {
		if (child.tagName === "#FRAGMENT") {
			for (const fragmentChild of [...child.children]) this.appendChild(fragmentChild);
			child.children.length = 0;
			return child;
		}
		child.parentElement = this;
		this.children.push(child);
		return child;
	}

	removeChild<T extends FakeElement>(child: T): T {
		const index = this.children.indexOf(child);
		if (index >= 0) this.children.splice(index, 1);
		child.parentElement = null;
		return child;
	}

	set innerHTML(value: string) {
		this.html = value;
		this.children.length = 0;
		if (value) this.document.parseInto(this, value);
	}

	get innerHTML(): string {
		return this.html;
	}

	addEventListener(type: string, listener: EventListener): void {
		const listeners = this.listeners.get(type) ?? [];
		listeners.push(listener);
		this.listeners.set(type, listeners);
	}

	dispatchEvent(type: string): void {
		let propagationStopped = false;
		const event: { target: FakeElement; currentTarget: FakeElement; stopPropagation(): void } = {
			target: this,
			currentTarget: this,
			stopPropagation() {
				propagationStopped = true;
			},
		};
		let current: FakeElement | null = this;
		while (current) {
			event.currentTarget = current;
			current.inlineHandler?.call(current, event);
			for (const listener of current.listeners.get(type) ?? []) listener(event);
			if (propagationStopped) break;
			current = current.parentElement;
		}
	}

	click(): void {
		if (this.tagName === "A") this.document.downloads.push({ blob: this.document.lastBlob, filename: this.download });
		this.dispatchEvent("click");
	}

	select(): void {}

	scrollIntoView(): void {
		this.scrolled = true;
		this.document.scrolledIds.push(this.id);
	}

	cloneNode(deep = false): FakeElement {
		const clone = new FakeElement(this.document, this.tagName);
		clone.html = this.html;
		clone.id = this.id;
		clone.className = this.className;
		clone.classList.add(...this.classList.toString().split(/\s+/).filter(Boolean));
		clone.dataset = { ...this.dataset };
		clone.href = this.href;
		clone.download = this.download;
		for (const [name, value] of this.attributes) clone.setAttribute(name, value);
		if (this.inlineHandler) clone.inlineHandler = this.inlineHandler;
		if (deep) for (const child of this.children) clone.appendChild(child.cloneNode(true));
		return clone;
	}

	querySelector(selector: string): FakeElement | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}

	querySelectorAll(selector: string): FakeElement[] {
		const results: FakeElement[] = [];
		const visit = (node: FakeElement) => {
			for (const child of node.children) {
				if (matches(child, selector)) results.push(child);
				visit(child);
			}
		};
		visit(this);
		return results;
	}

	closest(selector: string): FakeElement | null {
		let current: FakeElement | null = this;
		while (current) {
			if (matches(current, selector)) return current;
			current = current.parentElement;
		}
		return null;
	}

	contains(element: FakeElement): boolean {
		let current: FakeElement | null = element;
		while (current) {
			if (current === this) return true;
			current = current.parentElement;
		}
		return false;
	}
}

class FakeDocument {
	readonly body: FakeElement;
	readonly documentElement: FakeElement;
	readonly downloads: DownloadRecord[] = [];
	readonly scrolledIds: string[] = [];
	lastBlob = new Blob([]);
	private context?: Context;
	private readonly listeners = new Map<string, EventListener[]>();
	activeElement: FakeElement | null = null;
	selectionText = "";

	constructor(sessionData: string) {
		this.body = this.createElement("body");
		this.documentElement = this.createElement("html");
		this.documentElement.appendChild(this.body);
		const content = this.createElement("main");
		content.setAttribute("id", "content");
		this.body.appendChild(content);
		for (const id of [
			"hamburger",
			"sidebar",
			"sidebar-overlay",
			"sidebar-close",
			"sidebar-resizer",
			"tree-search",
			"tree-container",
			"tree-status",
			"header-container",
			"messages",
			"image-modal",
			"modal-image",
		]) {
			const element = this.createElement(id === "tree-search" ? "input" : "div");
			element.setAttribute("id", id);
			if (id === "header-container" || id === "messages") content.appendChild(element);
			else this.body.appendChild(element);
		}
		const sessionElement = this.createElement("script");
		sessionElement.setAttribute("id", "session-data");
		sessionElement.textContent = sessionData;
		this.body.appendChild(sessionElement);
	}

	setContext(context: Context): void {
		this.context = context;
	}

	createElement(tagName: string): FakeElement {
		if (tagName === "template") return new FakeTemplateElement(this);
		return new FakeElement(this, tagName);
	}

	createDocumentFragment(): FakeElement {
		return new FakeElement(this, "#fragment");
	}

	getElementById(id: string): FakeElement | null {
		return this.find((element) => element.id === id);
	}

	querySelector(selector: string): FakeElement | null {
		if (matches(this.body, selector)) return this.body;
		return this.body.querySelector(selector);
	}

	querySelectorAll(selector: string): FakeElement[] {
		const results = matches(this.body, selector) ? [this.body] : [];
		return results.concat(this.body.querySelectorAll(selector));
	}

	addEventListener(type: string, listener: EventListener): void {
		const listeners = this.listeners.get(type) ?? [];
		listeners.push(listener);
		this.listeners.set(type, listeners);
	}

	dispatchEvent(type: string): void {
		const event = { target: this.body, currentTarget: this.body, stopPropagation() {} };
		for (const listener of this.listeners.get(type) ?? []) listener(event);
	}

	compileInlineHandler(source: string): InlineHandler {
		if (!this.context) throw new Error("DOM context is not initialized");
		const handler = runInContext(`(function(event) { ${source} })`, this.context) as InlineHandler;
		return handler;
	}

	parseInto(parent: FakeElement, html: string): void {
		const stack: FakeElement[] = [parent];
		const tagPattern = /<\/?([a-zA-Z][\w-]*)(\s[^>]*)?>/g;
		let match: RegExpExecArray | null;
		while (true) {
			match = tagPattern.exec(html);
			if (!match) break;
			const token = match[0];
			const tagName = match[1];
			if (token.startsWith("</")) {
				for (let i = stack.length - 1; i > 0; i--) {
					if (stack[i].tagName === tagName.toUpperCase()) {
						stack.length = i;
						break;
					}
				}
				continue;
			}
			const element = this.createElement(tagName);
			const attributes = match[2] ?? "";
			const attributePattern = /([\w:-]+)(?:\s*=\s*"([^"]*)")?/g;
			let attribute: RegExpExecArray | null;
			while (true) {
				attribute = attributePattern.exec(attributes);
				if (!attribute) break;
				element.setAttribute(attribute[1], attribute[2] ?? "");
			}
			stack[stack.length - 1].appendChild(element);
			if (!/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i.test(tagName))
				stack.push(element);
		}
	}

	private find(predicate: (element: FakeElement) => boolean): FakeElement | null {
		const visit = (element: FakeElement): FakeElement | null => {
			if (predicate(element)) return element;
			for (const child of element.children) {
				const result = visit(child);
				if (result) return result;
			}
			return null;
		};
		return visit(this.documentElement);
	}
}

class FakeTemplateElement extends FakeElement {
	readonly content: FakeElement;

	private readonly ownerDocument: FakeDocument;

	constructor(ownerDocument: FakeDocument) {
		super(ownerDocument, "template");
		this.ownerDocument = ownerDocument;
		this.content = ownerDocument.createDocumentFragment();
	}

	override set innerHTML(value: string) {
		this.content.children.length = 0;
		this.ownerDocument.parseInto(this.content, value);
	}

	override get innerHTML(): string {
		return "";
	}
}

function matches(element: FakeElement, selector: string): boolean {
	if (selector.startsWith("#")) return element.id === selector.slice(1);
	const dataMatch = selector.match(/^\[data-([\w-]+)(?:="([^"]*)")?\]$/);
	if (dataMatch) {
		const key = dataMatch[1].replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
		return (
			element.dataset[key] !== undefined && (dataMatch[2] === undefined || element.dataset[key] === dataMatch[2])
		);
	}
	const classMatch = selector.match(/^([\w-]+)?((?:\.[\w-]+)+)$/);
	if (classMatch) {
		if (classMatch[1] && element.tagName !== classMatch[1].toUpperCase()) return false;
		return classMatch[2]
			.slice(1)
			.split(".")
			.every((name) => element.classList.contains(name));
	}
	if (selector.startsWith(".")) return element.classList.contains(selector.slice(1));
	return element.tagName === selector.toUpperCase();
}

const inspectTool = {
	name: "inspect",
	description: "Inspect a value",
	parameters: {
		type: "object",
		properties: {
			value: { type: "string", description: "Value to inspect" },
		},
		required: ["value"],
	} as never,
};

const vendorPaths = ["vendor/marked.min.js", "vendor/marked-cjk-friendly.min.js", "vendor/highlight.min.js"] as const;

async function stageExportHtmlPackage(): Promise<string> {
	const packageDir = mkdtempSync(join(tmpdir(), "pi-export-package-"));
	try {
		const exportDir = join(packageDir, "dist", "core", "export-html");
		mkdirSync(join(exportDir, "vendor"), { recursive: true });
		for (const path of ["template.html", "template.css", ...vendorPaths]) {
			writeFileSync(
				join(exportDir, path),
				readFileSync(new URL(`../src/core/export-html/${path}`, import.meta.url)),
			);
		}
		const generatedViewerPath = join(exportDir, "template.js");
		await buildExportHtmlViewer({ inputPath: DEFAULT_INPUT_PATH, outputPath: generatedViewerPath });
		return packageDir;
	} catch (error) {
		rmSync(packageDir, { recursive: true, force: true });
		throw error;
	}
}

function legacySessionEntryData(tempDir: string): string {
	const timestamp = new Date(0).toISOString();
	const header = {
		type: "session",
		version: CURRENT_SESSION_VERSION,
		id: "legacy-interaction-test",
		timestamp,
		cwd: tempDir,
	} satisfies SessionHeader;
	const user: SessionMessageEntry = {
		type: "message",
		id: "legacy-user-1",
		parentId: null,
		timestamp,
		message: { role: "user", content: "Legacy session", timestamp: 0 },
	};
	return Buffer.from(`${JSON.stringify(header)}\n${JSON.stringify(user)}\n`).toString("base64");
}

function sessionEntryData(tempDir: string): string {
	const timestamp = new Date(0).toISOString();
	const header = {
		type: "session",
		version: CURRENT_SESSION_VERSION,
		id: "interaction-test",
		timestamp,
		cwd: tempDir,
	} satisfies SessionHeader;
	const system: SessionMessageEntry = {
		type: "message",
		id: "system-1",
		parentId: null,
		timestamp,
		message: {
			role: "system",
			content: Array.from({ length: 12 }, (_, index) => `System instruction ${index + 1}`).join("\n"),
			toolsAdded: [inspectTool],
			timestamp: 0,
		},
	};
	const skill: SessionMessageEntry = {
		type: "message",
		id: "skill-1",
		parentId: system.id,
		timestamp,
		message: {
			role: "user",
			content: '<skill name="demo" location="/tmp/demo">\nSkill **content**\n</skill>\n\nUser request',
			timestamp: 0,
		},
	};
	const user: SessionMessageEntry = {
		type: "message",
		id: "user-1",
		parentId: skill.id,
		timestamp,
		message: { role: "user", content: "Run the command", timestamp: 0 },
	};
	const assistant: SessionMessageEntry = {
		type: "message",
		id: "assistant-1",
		parentId: user.id,
		timestamp,
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id: "call-1", name: "bash", arguments: { command: "printf test" } }],
			api: "anthropic-messages",
			provider: "test",
			model: "offline-model",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "toolUse",
			timestamp: 0,
		},
	};
	const toolResult: SessionMessageEntry = {
		type: "message",
		id: "tool-1",
		parentId: assistant.id,
		timestamp,
		message: {
			role: "toolResult",
			toolCallId: "call-1",
			toolName: "bash",
			content: [{ type: "text", text: Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n") }],
			isError: false,
			timestamp: 0,
		},
	};
	const compaction: CompactionEntry = {
		type: "compaction",
		id: "compaction-1",
		parentId: toolResult.id,
		timestamp,
		summary: "Keep the important context",
		firstKeptEntryId: toolResult.id,
		tokensBefore: 1234,
	};
	return Buffer.from(
		`${[header, system, skill, user, assistant, toolResult, compaction].map((entry) => JSON.stringify(entry)).join("\n")}\n`,
	).toString("base64");
}

async function loadStandaloneViewer(
	html: string,
	search: string,
): Promise<{ document: FakeDocument; context: Context }> {
	const sessionData = html.match(/<script id="session-data" type="application\/json">([^<]+)<\/script>/)?.[1];
	if (!sessionData) throw new Error("Missing exported session data");
	const document = new FakeDocument(sessionData);
	const downloads: DownloadRecord[] = document.downloads;
	const BrowserUrl = class extends URL {
		static createObjectURL(blob: Blob): string {
			document.lastBlob = blob;
			return "blob:pi-export-test";
		}

		static revokeObjectURL(): void {}
	};
	const contextObject: Record<string, unknown> = {
		atob,
		Blob,
		TextDecoder,
		URL: BrowserUrl,
		URLSearchParams,
		console,
		document,
		navigator: { clipboard: undefined },
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		location: { href: `file:///tmp/export.html${search}`, search },
		getSelection: () => ({ toString: () => document.selectionText }),
		matchMedia: () => ({ matches: false, addListener() {}, removeListener() {} }),
		addEventListener() {},
		removeEventListener() {},
		localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
	};
	const context = createContext(contextObject);
	contextObject.window = contextObject;
	document.setContext(context);
	const scripts = [...html.matchAll(/<script(?:[^>]*)>([\s\S]*?)<\/script>/g)]
		.filter((match) => !match[0].includes('id="session-data"'))
		.map((match) => match[1]);
	for (const script of scripts) runInContext(script, context);
	await new Promise((resolve) => setTimeout(resolve, 10));
	expect(downloads).toHaveLength(0);
	return { document, context };
}

describe("standalone HTML export interactions", () => {
	let tempDir: string;
	let packageDir: string;
	let html: string;
	let legacyHtml: string;
	let envStubbed = false;

	beforeAll(async () => {
		try {
			initTheme("dark");
			tempDir = mkdtempSync(join(tmpdir(), "pi-export-interactions-"));
			packageDir = await stageExportHtmlPackage();
			vi.stubEnv("PI_PACKAGE_DIR", packageDir);
			envStubbed = true;

			const sessionPath = join(tempDir, "session.jsonl");
			writeFileSync(sessionPath, Buffer.from(sessionEntryData(tempDir), "base64"));
			html = readFileSync(await exportFromFile(sessionPath, join(tempDir, "out.html")), "utf8");

			const legacySessionPath = join(tempDir, "legacy-session.jsonl");
			writeFileSync(legacySessionPath, Buffer.from(legacySessionEntryData(tempDir), "base64"));
			const legacySession = SessionManager.open(legacySessionPath);
			const legacyOutputPath = join(tempDir, "legacy-out.html");
			await exportSessionToHtml(
				legacySession,
				{ systemPrompt: "", tools: [inspectTool] } as never,
				legacyOutputPath,
			);
			legacyHtml = readFileSync(legacyOutputPath, "utf8");
		} catch (error) {
			if (envStubbed) vi.unstubAllEnvs();
			if (tempDir) rmSync(tempDir, { recursive: true, force: true });
			if (packageDir) rmSync(packageDir, { recursive: true, force: true });
			throw error;
		}
	});

	afterAll(() => {
		if (envStubbed) vi.unstubAllEnvs();
		if (tempDir) rmSync(tempDir, { recursive: true, force: true });
		if (packageDir) rmSync(packageDir, { recursive: true, force: true });
	});

	it("deep-links to the requested session entry and scrolls it into view", async () => {
		const { document } = await loadStandaloneViewer(html, "?leafId=tool-1&targetId=user-1");
		expect(document.scrolledIds).toContain("entry-user-1");
		expect(document.getElementById("tree-status")?.textContent).toContain("entries");
	});

	it("expands tool output through delegated clicks while preserving selection and propagation", async () => {
		const { document } = await loadStandaloneViewer(html, "");
		const output = document.querySelector(".tool-output.expandable");
		expect(output).not.toBeNull();
		expect(output?.getAttribute("onclick")).toBeNull();
		expect(output?.getAttribute("data-action")).toBe("toggle-tool-output");
		expect(output?.classList.contains("expanded")).toBe(false);

		const nested = output?.querySelector(".output-preview");
		expect(nested).not.toBeNull();
		let parentClicks = 0;
		output?.addEventListener("click", () => {
			parentClicks++;
		});
		nested?.click();
		expect(output?.classList.contains("expanded")).toBe(true);
		expect(parentClicks).toBe(1);

		output?.classList.remove("expanded");
		document.selectionText = "selected tool output";
		nested?.click();
		expect(output?.classList.contains("expanded")).toBe(false);

		document.selectionText = "";
		nested?.click();
		expect(output?.classList.contains("expanded")).toBe(true);

		// Re-render the message pane through tree navigation; delegated handling must survive.
		document.querySelector(".tree-node")?.click();
		const rerenderedOutput = document.querySelector(".tool-output.expandable");
		const rerenderedNested = rerenderedOutput?.querySelector(".output-preview");
		expect(rerenderedOutput).not.toBeNull();
		rerenderedNested?.click();
		expect(rerenderedOutput?.classList.contains("expanded")).toBe(true);
	});

	it("expands legacy header tools through the stable content ancestor", async () => {
		const { document } = await loadStandaloneViewer(legacyHtml, "");
		const header = document.getElementById("header-container");
		const toolItem = header?.querySelector(".tool-item");
		const toolName = toolItem?.querySelector(".tool-item-name");
		expect(toolItem).not.toBeNull();
		expect(header?.contains(toolItem!)).toBe(true);
		expect(document.getElementById("messages")?.querySelector(".tool-item")).toBeNull();
		expect(toolItem?.classList.contains("params-expanded")).toBe(false);

		toolName?.click();
		expect(toolItem?.classList.contains("params-expanded")).toBe(true);
		toolName?.click();
		expect(toolItem?.classList.contains("params-expanded")).toBe(false);

		document.selectionText = "selected legacy tool";
		toolName?.click();
		expect(toolItem?.classList.contains("params-expanded")).toBe(false);
	});

	it("expands parameterized tools through delegated clicks without duplicate toggles", async () => {
		const { document } = await loadStandaloneViewer(html, "");
		const toolItem = document.querySelector(".tool-item");
		expect(toolItem).not.toBeNull();
		expect(toolItem?.getAttribute("onclick")).toBeNull();
		expect(toolItem?.getAttribute("data-action")).toBe("toggle-tool-item");
		expect(toolItem?.classList.contains("params-expanded")).toBe(false);

		const header = toolItem?.querySelector(".tool-item-name");
		const nested = toolItem?.querySelector(".tool-param-desc");
		expect(header).not.toBeNull();
		expect(nested).not.toBeNull();

		let toolItemClicks = 0;
		let messageClicks = 0;
		toolItem?.addEventListener("click", () => {
			toolItemClicks++;
		});
		document.getElementById("messages")?.addEventListener("click", () => {
			messageClicks++;
		});

		header?.click();
		expect(toolItem?.classList.contains("params-expanded")).toBe(true);
		expect(toolItemClicks).toBe(1);
		expect(messageClicks).toBe(1);

		// Clicking a nested parameter bubbles to the same delegated handler exactly once.
		nested?.click();
		expect(toolItem?.classList.contains("params-expanded")).toBe(false);
		expect(toolItemClicks).toBe(2);
		expect(messageClicks).toBe(2);

		// Text selection prevents the toggle but does not suppress normal bubbling.
		document.selectionText = "selected parameter";
		header?.click();
		expect(toolItem?.classList.contains("params-expanded")).toBe(false);
		expect(toolItemClicks).toBe(3);
		expect(messageClicks).toBe(3);

		// The delegated listener is attached to #messages, so rerendering the message pane does not duplicate it.
		document.selectionText = "";
		document.querySelector(".tree-node")?.click();
		const rerenderedToolItem = document.querySelector(".tool-item");
		const rerenderedHeader = rerenderedToolItem?.querySelector(".tool-item-name");
		expect(rerenderedToolItem).not.toBeNull();
		expect(rerenderedToolItem?.classList.contains("params-expanded")).toBe(false);
		rerenderedHeader?.click();
		expect(rerenderedToolItem?.classList.contains("params-expanded")).toBe(true);
	});

	it("preserves stopPropagation for nested tool content", async () => {
		const { document } = await loadStandaloneViewer(html, "");
		const toolItem = document.querySelector(".tool-item");
		const nested = toolItem?.querySelector(".tool-param-desc");
		expect(toolItem).not.toBeNull();
		expect(nested).not.toBeNull();

		nested?.addEventListener("click", (event) => {
			event.stopPropagation();
		});
		nested?.click();
		expect(toolItem?.classList.contains("params-expanded")).toBe(false);

		toolItem?.click();
		expect(toolItem?.classList.contains("params-expanded")).toBe(true);
	});

	it("expands compaction through delegated clicks while preserving selection, propagation, and rerender", async () => {
		const { document } = await loadStandaloneViewer(html, "");
		const compaction = document.querySelector(".compaction");
		expect(compaction).not.toBeNull();
		expect(compaction?.getAttribute("onclick")).toBeNull();
		expect(compaction?.getAttribute("data-action")).toBe("toggle-compaction");
		expect(compaction?.classList.contains("expanded")).toBe(false);

		const nested = compaction?.querySelector(".compaction-content");
		expect(nested).not.toBeNull();
		let parentClicks = 0;
		compaction?.addEventListener("click", () => {
			parentClicks++;
		});
		nested?.click();
		expect(compaction?.classList.contains("expanded")).toBe(true);
		expect(parentClicks).toBe(1);

		compaction?.classList.remove("expanded");
		document.selectionText = "selected compaction summary";
		nested?.click();
		expect(compaction?.classList.contains("expanded")).toBe(false);
		expect(parentClicks).toBe(2);

		document.selectionText = "";
		nested?.click();
		expect(compaction?.classList.contains("expanded")).toBe(true);

		// Re-render the message pane through tree navigation; delegated handling must survive.
		document.querySelector(".tree-node")?.click();
		const rerenderedCompaction = document.querySelector(".compaction");
		const rerenderedNested = rerenderedCompaction?.querySelector(".compaction-content");
		expect(rerenderedCompaction).not.toBeNull();
		expect(rerenderedNested).not.toBeNull();
		expect(rerenderedCompaction?.classList.contains("expanded")).toBe(false);
		rerenderedNested?.click();
		expect(rerenderedCompaction?.classList.contains("expanded")).toBe(true);
	});

	it("expands system prompts through delegated clicks while preserving selection, bubbling, and rerender", async () => {
		const { document } = await loadStandaloneViewer(html, "");
		const systemPrompt = document.querySelector(".system-prompt.expandable");
		expect(systemPrompt).not.toBeNull();
		expect(systemPrompt?.getAttribute("onclick")).toBeNull();
		expect(systemPrompt?.getAttribute("data-action")).toBe("toggle-system-prompt");
		expect(systemPrompt?.classList.contains("expanded")).toBe(false);

		const nested = systemPrompt?.querySelector(".system-prompt-preview");
		expect(nested).not.toBeNull();
		let parentClicks = 0;
		systemPrompt?.addEventListener("click", () => {
			parentClicks++;
		});
		nested?.click();
		expect(systemPrompt?.classList.contains("expanded")).toBe(true);
		expect(parentClicks).toBe(1);

		systemPrompt?.classList.remove("expanded");
		document.selectionText = "selected system prompt";
		nested?.click();
		expect(systemPrompt?.classList.contains("expanded")).toBe(false);
		expect(parentClicks).toBe(2);

		document.selectionText = "";
		nested?.click();
		expect(systemPrompt?.classList.contains("expanded")).toBe(true);

		// Re-render the message pane through tree navigation; delegated handling must survive.
		document.querySelector(".tree-node")?.click();
		const rerenderedSystemPrompt = document.querySelector(".system-prompt.expandable");
		const rerenderedNested = rerenderedSystemPrompt?.querySelector(".system-prompt-header");
		expect(rerenderedSystemPrompt).not.toBeNull();
		expect(rerenderedNested).not.toBeNull();
		expect(rerenderedSystemPrompt?.classList.contains("expanded")).toBe(false);
		rerenderedNested?.click();
		expect(rerenderedSystemPrompt?.classList.contains("expanded")).toBe(true);
	});

	it("expands skill invocations through delegated clicks while preserving selection and propagation", async () => {
		const { document } = await loadStandaloneViewer(html, "");
		const invocation = document.querySelector(".skill-invocation");
		expect(invocation).not.toBeNull();
		expect(invocation?.getAttribute("onclick")).toBeNull();
		expect(invocation?.getAttribute("data-action")).toBe("toggle-skill-invocation");
		expect(invocation?.classList.contains("expanded")).toBe(false);

		const nested = invocation?.querySelector(".skill-invocation-content");
		expect(nested).not.toBeNull();
		let parentClicks = 0;
		invocation?.addEventListener("click", () => {
			parentClicks++;
		});
		nested?.click();
		expect(invocation?.classList.contains("expanded")).toBe(true);
		expect(parentClicks).toBe(1);

		invocation?.classList.remove("expanded");
		document.selectionText = "selected skill content";
		nested?.click();
		expect(invocation?.classList.contains("expanded")).toBe(false);

		document.selectionText = "";
		nested?.click();
		expect(invocation?.classList.contains("expanded")).toBe(true);

		// Re-render the message pane through tree navigation; delegated handling must survive.
		document.querySelector(".tree-node")?.click();
		const rerenderedInvocation = document.querySelector(".skill-invocation");
		const rerenderedNested = rerenderedInvocation?.querySelector(".skill-invocation-content");
		expect(rerenderedInvocation).not.toBeNull();
		rerenderedNested?.click();
		expect(rerenderedInvocation?.classList.contains("expanded")).toBe(true);
	});

	it("downloads the current session as JSONL with its session id", async () => {
		const { document } = await loadStandaloneViewer(html, "");
		const downloadButton = document.querySelector(".download-json-btn");
		expect(downloadButton).not.toBeNull();
		expect(downloadButton?.getAttribute("onclick")).toBeNull();
		// Exercise the browser event path: the listener attached during initialization must trigger the download.
		downloadButton?.click();
		expect(document.downloads).toHaveLength(1);
		expect(document.downloads[0].filename).toBe("interaction-test.jsonl");
		expect(await document.downloads[0].blob.text()).toContain('"id":"interaction-test"');
	});
});
