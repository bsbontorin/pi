import assert from "node:assert/strict";
import { test } from "node:test";
import type { Component } from "../src/tui.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

class Lines implements Component {
	lines: string[] = [];

	render(): string[] {
		return this.lines;
	}

	invalidate(): void {}
}

test("streaming after tool output preserves earlier lines in scrollback", async () => {
	const terminal = new VirtualTerminal(80, 12);
	const tui = new TuiMainScreen(terminal);
	const lines = new Lines();
	tui.addChild(lines);
	tui.start();

	try {
		const expected: string[] = [];
		for (const [label, count] of [
			["PRE-TOOL", 20],
			["TOOL", 24],
			["POST-TOOL", 6],
		] as const) {
			// Redraw once without changes between phases, as during a tool-call pause.
			tui.renderNow();
			await terminal.flush();
			for (let index = 1; index <= count; index++) {
				const line = `${label} LINE ${String(index).padStart(2, "0")}`;
				expected.push(line);
				lines.lines = [...lines.lines, line];
				tui.renderNow();
				await terminal.flush();
			}
		}
		const rendered = terminal
			.getScrollBuffer()
			.map((line) => line.trimEnd())
			.filter(Boolean);
		assert.deepEqual(rendered, expected);
	} finally {
		tui.stop();
	}
});
