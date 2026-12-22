import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KEYBINDINGS, KeybindingsManager } from "../src/core/keybindings.ts";

describe("Alpine keybinding defaults", () => {
	it("applies the Linux defaults consistently", () => {
		expect(KEYBINDINGS["app.clipboard.pasteImage"].defaultKeys).toBe("ctrl+v");
		expect(KEYBINDINGS["tui.altScreen.search"].defaultKeys).toBe("ctrl+shift+f");
		expect(KEYBINDINGS["app.message.followUp"].defaultKeys).toBe("alt+enter");
		expect(KEYBINDINGS["app.model.cycleBackward"].defaultKeys).toBe("shift+ctrl+p");
		expect(KEYBINDINGS["tui.editor.undo"].defaultKeys).toBe("ctrl+-");
		expect(KEYBINDINGS["tui.altScreen.previousPrompt"].defaultKeys).toEqual(["ctrl+shift+up", "ctrl+up"]);
		expect(KEYBINDINGS["tui.altScreen.nextPrompt"].defaultKeys).toEqual(["ctrl+shift+down", "ctrl+down"]);
		expect(KEYBINDINGS["app.message.dequeue"].defaultKeys).toBe("alt+up");
	});
});

describe("KeybindingsManager file loading", () => {
	it("reports a parse error in keybindings.json and falls back to defaults", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-keybindings-"));
		try {
			const path = join(dir, "keybindings.json");
			writeFileSync(path, '{"app.exit": ["ctrl+q"],}\n');
			const manager = KeybindingsManager.create(dir);
			expect(manager.getLoadError()).toMatch(`Invalid keybindings file ${path}: `);
			expect(manager.getKeys("app.exit")).toEqual(["ctrl+d"]);

			writeFileSync(path, '{"app.exit": ["ctrl+q"]}\n');
			manager.reload();
			expect(manager.getLoadError()).toBeUndefined();
			expect(manager.getKeys("app.exit")).toEqual(["ctrl+q"]);

			writeFileSync(path, "[]\n");
			manager.reload();
			expect(manager.getLoadError()).toBe(`Invalid keybindings file ${path}: expected a JSON object`);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
