import assert from "node:assert";
import { describe, it } from "node:test";
import { isImageLine } from "../src/terminal-image.ts";

describe("image line detection", () => {
	it("finds Kitty graphics after text and ANSI sequences", () => {
		for (const prefix of ["", "text ", "\x1b[31merror\x1b[0m "]) {
			assert.strictEqual(isImageLine(`${prefix}\x1b_Ga=T,f=100;data\x1b\\`), true);
		}
	});

	it("finds graphics in very long lines", () => {
		assert.strictEqual(isImageLine(`prefix \x1b_Ga=T;${"A".repeat(304000)} suffix`), true);
	});

	it("does not classify ordinary text as an image", () => {
		assert.strictEqual(isImageLine("ordinary text ".repeat(10000)), false);
	});
});
