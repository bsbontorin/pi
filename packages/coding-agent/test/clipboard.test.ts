import type { NativeClipboard } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { copyToClipboard, readClipboardFilePaths, readClipboardText } from "../src/utils/clipboard.ts";

const mocks = vi.hoisted(() => ({
	getNativeClipboard: vi.fn<() => NativeClipboard | undefined>(),
	command:
		vi.fn<
			(
				command: string,
				args: readonly string[],
				options?: { input?: string; timeoutMs?: number },
			) => Promise<Buffer | undefined>
		>(),
}));
vi.mock("@earendil-works/pi-tui", () => ({ getNativeClipboard: mocks.getNativeClipboard }));
vi.mock("../src/utils/clipboard-command.ts", () => ({ runClipboardCommand: mocks.command }));

beforeEach(() => {
	vi.resetAllMocks();
	for (const name of [
		"SSH_CONNECTION",
		"SSH_CLIENT",
		"MOSH_CONNECTION",
		"WAYLAND_DISPLAY",
		"DISPLAY",
		"PI_CLIPBOARD_OSC52",
	]) {
		vi.stubEnv(name, "");
	}
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("Linux clipboard", () => {
	test("reads Wayland text without falling through on empty success", async () => {
		vi.stubEnv("WAYLAND_DISPLAY", "wayland-0");
		vi.stubEnv("DISPLAY", ":0");
		mocks.command.mockResolvedValue(Buffer.alloc(0));
		expect(await readClipboardText()).toBeNull();
		expect(mocks.command).toHaveBeenCalledOnce();
		expect(mocks.command).toHaveBeenCalledWith("wl-paste", ["--no-newline", "--type", "text"], { timeoutMs: 5000 });
	});

	test("falls back from Wayland to X11 commands", async () => {
		vi.stubEnv("WAYLAND_DISPLAY", "wayland-0");
		vi.stubEnv("DISPLAY", ":0");
		mocks.command.mockImplementation(async (name) => (name === "xsel" ? Buffer.from("hello") : undefined));
		expect(await readClipboardText()).toBe("hello");
		expect(mocks.command.mock.calls.map(([name]) => name)).toEqual(["wl-paste", "xclip", "xsel"]);
	});

	test("reads the native X11 clipboard after command failures", async () => {
		vi.stubEnv("DISPLAY", ":0");
		mocks.command.mockResolvedValue(undefined);
		mocks.getNativeClipboard.mockReturnValue({ getText: async () => "native", getImage: async () => null });
		expect(await readClipboardText()).toBe("native");
	});

	test("handles native clipboard read failures", async () => {
		mocks.getNativeClipboard.mockReturnValue({
			getText: async () => {
				throw new Error("unavailable");
			},
			getImage: async () => null,
		});
		expect(await readClipboardText()).toBeNull();
	});

	test("reads local file URLs from Wayland, ignoring invalid or remote entries", async () => {
		vi.stubEnv("WAYLAND_DISPLAY", "wayland-0");
		mocks.command.mockResolvedValue(
			Buffer.from(
				"# comment\r\nfile:///tmp/a%20b.png\r\nfile:///tmp/a%5Cb\r\nfile://remote/tmp/no\r\nhttps://example.com\r\nfile:///tmp/a%00b\r\n",
			),
		);
		expect(await readClipboardFilePaths()).toEqual(["/tmp/a b.png", "/tmp/a\\b"]);
		expect(mocks.command).toHaveBeenCalledWith("wl-paste", ["--no-newline", "--type", "text/uri-list"], {
			timeoutMs: 5000,
		});
	});

	test("reads X11 file URLs when Wayland is unavailable", async () => {
		vi.stubEnv("WAYLAND_DISPLAY", "wayland-0");
		vi.stubEnv("DISPLAY", ":0");
		mocks.command.mockImplementation(async (name) => (name === "xclip" ? Buffer.from("file:///tmp/a\n") : undefined));
		expect(await readClipboardFilePaths()).toEqual(["/tmp/a"]);
		expect(mocks.command).toHaveBeenCalledWith("xclip", ["-selection", "clipboard", "-out", "-t", "text/uri-list"], {
			timeoutMs: 5000,
		});
	});

	test("returns no file paths when the clipboard has no local file URLs", async () => {
		vi.stubEnv("DISPLAY", ":0");
		mocks.command.mockResolvedValue(Buffer.from("https://example.com\n"));
		expect(await readClipboardFilePaths()).toBeNull();
	});

	test("writes text through Wayland", async () => {
		vi.stubEnv("WAYLAND_DISPLAY", "wayland-0");
		mocks.command.mockResolvedValue(Buffer.alloc(0));
		await copyToClipboard("hello");
		expect(mocks.command).toHaveBeenCalledWith("wl-copy", ["-t", "text/plain"], { input: "hello", timeoutMs: 5000 });
	});

	test("falls back to xsel when other writers fail", async () => {
		vi.stubEnv("WAYLAND_DISPLAY", "wayland-0");
		vi.stubEnv("DISPLAY", ":0");
		mocks.command.mockImplementation(async (name) => (name === "xsel" ? Buffer.alloc(0) : undefined));
		await copyToClipboard("hello");
		expect(mocks.command.mock.calls.map(([name]) => name)).toEqual(["wl-copy", "xclip", "xsel"]);
	});

	test("reports a failed desktop write", async () => {
		vi.stubEnv("DISPLAY", ":0");
		mocks.command.mockResolvedValue(undefined);
		await expect(copyToClipboard("hello")).rejects.toThrow("install `xclip` or `xsel`");
	});

	test("uses OSC 52 for a headless terminal", async () => {
		const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		await copyToClipboard("hello");
		expect(write).toHaveBeenCalledWith(`\x1b]52;c;${Buffer.from("hello").toString("base64")}\x07`);
	});

	test("sends OSC 52 to remote terminals after a successful local copy", async () => {
		vi.stubEnv("DISPLAY", ":0");
		vi.stubEnv("SSH_CONNECTION", "client server");
		mocks.command.mockResolvedValue(Buffer.alloc(0));
		const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		await copyToClipboard("hello");
		expect(write).toHaveBeenCalledOnce();
	});

	test("rejects oversized text without a desktop clipboard", async () => {
		await expect(copyToClipboard("a".repeat(100_000))).rejects.toThrow("exceeds the OSC 52 size limit");
	});
});
