import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Component, OverlayAnchor } from "../src/tui.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

class Content implements Component {
	lines: string[];
	constructor(lines: string[]) {
		this.lines = lines;
	}
	render(): string[] {
		return this.lines;
	}
	invalidate(): void {}
}

async function frame(tui: TuiMainScreen, terminal: VirtualTerminal): Promise<string[]> {
	tui.renderNow();
	await terminal.flush();
	return terminal.getViewport();
}

describe("overlay positioning and updates", () => {
	const cases: [OverlayAnchor, number, number][] = [
		["top-left", 0, 0],
		["top-center", 0, 8],
		["top-right", 0, 16],
		["left-center", 2, 0],
		["center", 2, 8],
		["right-center", 2, 16],
		["bottom-left", 5, 0],
		["bottom-center", 5, 8],
		["bottom-right", 5, 16],
	];
	for (const [anchor, row, col] of cases) {
		it(`positions ${anchor} at the expected cell`, async () => {
			const terminal = new VirtualTerminal(20, 6);
			const tui = new TuiMainScreen(terminal);
			tui.addChild(new Content([]));
			tui.start();
			try {
				tui.showOverlay(new Content(["TEST"]), { anchor, width: 4 });
				const viewport = await frame(tui, terminal);
				assert.equal(viewport[row]?.indexOf("TEST"), col);
				assert.equal(viewport.filter((line) => line.includes("TEST")).length, 1);
			} finally {
				tui.stop();
			}
		});
	}

	it("updates, hides, restores and removes an overlay without disturbing underlying content", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiMainScreen(terminal);
		const overlay = new Content(["FIRST"]);
		tui.addChild(new Content(["abcdefghijklmnopqrst"]));
		tui.start();
		try {
			const handle = tui.showOverlay(overlay, { row: 0, col: 4, width: 6 });
			assert.equal((await frame(tui, terminal))[0], "abcdFIRST klmnopqrst");
			overlay.lines = ["NEXT"];
			assert.equal((await frame(tui, terminal))[0], "abcdNEXT  klmnopqrst");
			handle.setHidden(true);
			assert.equal((await frame(tui, terminal))[0], "abcdefghijklmnopqrst");
			handle.setHidden(false);
			assert.equal((await frame(tui, terminal))[0], "abcdNEXT  klmnopqrst");
			handle.hide();
			assert.equal((await frame(tui, terminal))[0], "abcdefghijklmnopqrst");
		} finally {
			tui.stop();
		}
	});

	it("renders incremental styled and linked wide output within overlay bounds", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TuiMainScreen(terminal);
		const overlay = new Content([""]);
		tui.addChild(new Content(["abcdefghijklmnopqrst"]));
		tui.start();
		try {
			tui.showOverlay(overlay, { row: 0, col: 4, width: 6 });
			overlay.lines = ["\x1b[31mA\x1b[0m"];
			assert.equal((await frame(tui, terminal))[0], "abcdA     klmnopqrst");
			overlay.lines = ["\x1b[31mA\x1b[0m\x1b]8;;https://example.com\x07界B\x1b]8;;\x07EXTRA"];
			assert.equal((await frame(tui, terminal))[0], "abcdA界BEXklmnopqrst");
		} finally {
			tui.stop();
		}
	});
});
