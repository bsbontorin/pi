import { describe, expect, it } from "vitest";
import { getResourcePathKey } from "../src/core/source-info.ts";

describe("getResourcePathKey", () => {
	it("keeps case-sensitive paths and synthetic identifiers unchanged", () => {
		expect(getResourcePathKey("/home/Me/ext.ts")).not.toBe(getResourcePathKey("/home/me/ext.ts"));
		expect(getResourcePathKey("builtin:MCP")).toBe("builtin:MCP");
		expect(getResourcePathKey("builtin:MCP")).not.toBe(getResourcePathKey("builtin:mcp"));
		expect(getResourcePathKey("<inline:Name>")).toBe("<inline:Name>");
	});
});
