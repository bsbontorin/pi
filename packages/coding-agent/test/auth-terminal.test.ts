import { PassThrough } from "node:stream";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createProcessLoginTerminal } from "../src/cli/auth-terminal.ts";

const inputs: PassThrough[] = [];

afterEach(() => {
	vi.restoreAllMocks();
	for (const input of inputs) input.destroy();
	inputs.length = 0;
});

function setup() {
	const input = new PassThrough();
	inputs.push(input);
	// Readline only needs the readable stream; the test does not exercise TTY detection or raw mode.
	vi.spyOn(process, "stdin", "get").mockReturnValue(input as unknown as typeof process.stdin);
	vi.spyOn(process.stdout, "write").mockReturnValue(true);
	const controller = new AbortController();
	const interrupt = vi.fn(() => controller.abort());
	const terminal = createProcessLoginTerminal(interrupt);
	return { input, controller, interrupt, terminal };
}

type FakeTTY = PassThrough & {
	isTTY: true;
	isRaw: boolean;
	setRawMode: ReturnType<typeof vi.fn>;
};

type Flowing = boolean | null;

function setupSecret(
	options: { raw?: boolean; flowing?: Flowing; onInterrupt?: () => void; onRawMode?: (mode: boolean) => void } = {},
) {
	const input = new PassThrough() as FakeTTY;
	const controller = new AbortController();
	input.isTTY = true;
	input.isRaw = options.raw ?? false;
	if (options.flowing === true) input.resume();
	else if (options.flowing === false) input.pause();
	const setRawMode = vi.fn((mode: boolean) => {
		input.isRaw = mode;
		options.onRawMode?.(mode);
		return input;
	});
	input.setRawMode = setRawMode;
	const pause = vi.spyOn(input, "pause");
	const resume = vi.spyOn(input, "resume");
	inputs.push(input);
	vi.spyOn(process, "stdin", "get").mockReturnValue(input as unknown as typeof process.stdin);
	const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
	const interrupt = options.onInterrupt ?? vi.fn();
	const terminal = createProcessLoginTerminal(interrupt);
	return { input, controller, interrupt, output, pause, resume, terminal };
}

function expectListenersRemoved(input: FakeTTY) {
	expect(input.listenerCount("data")).toBe(0);
	expect(input.listenerCount("end")).toBe(0);
	expect(input.listenerCount("close")).toBe(0);
	expect(input.listenerCount("error")).toBe(0);
}

describe("auth terminal secrets", () => {
	test("reads a secret without echoing it and restores raw mode and a null flow as far as Node allows", async () => {
		const { input, controller, interrupt, output, pause, resume, terminal } = setupSecret({
			raw: false,
			flowing: null,
		});
		const answer = terminal.secret("API key: ", controller.signal);
		input.write("synthetic-secret\n");
		await expect(answer).resolves.toBe("synthetic-secret");
		expect(input.setRawMode).toHaveBeenNthCalledWith(1, true);
		expect(input.setRawMode).toHaveBeenLastCalledWith(false);
		expect(input.isRaw).toBe(false);
		expect(input.readableFlowing).toBe(false);
		expect(pause).toHaveBeenCalled();
		expect(resume).toHaveBeenCalled();
		expectListenersRemoved(input);
		expect(interrupt).not.toHaveBeenCalled();
		expect(output.mock.calls.flat().join("")).not.toContain("synthetic-secret");
	});

	test("preserves raw mode and flowing=true", async () => {
		const { input, controller, pause, resume, terminal } = setupSecret({ raw: true, flowing: true });
		const answer = terminal.secret("API key: ", controller.signal);
		input.write("synthetic-secret\n");
		await expect(answer).resolves.toBe("synthetic-secret");
		expect(input.setRawMode).not.toHaveBeenCalled();
		expect(input.isRaw).toBe(true);
		expect(input.readableFlowing).toBe(true);
		expect(pause).not.toHaveBeenCalled();
		expect(resume).toHaveBeenCalled();
		expectListenersRemoved(input);
	});

	test("restores readableFlowing=false", async () => {
		const { input, controller, terminal } = setupSecret({ raw: false, flowing: false });
		const answer = terminal.secret("API key: ", controller.signal);
		input.write("synthetic-secret\n");
		await expect(answer).resolves.toBe("synthetic-secret");
		expect(input.isRaw).toBe(false);
		expect(input.readableFlowing).toBe(false);
		expectListenersRemoved(input);
	});

	test.each(["end", "close"] as const)("treats stdin %s as EOF and invokes onInterrupt", async (event) => {
		const { input, controller, interrupt, terminal } = setupSecret();
		const answer = terminal.secret("API key: ", controller.signal);
		const rejected = expect(answer).rejects.toMatchObject({ message: "Login cancelled" });
		input.emit(event);
		await rejected;
		expect(interrupt).toHaveBeenCalledOnce();
		expect(input.isRaw).toBe(false);
		expectListenersRemoved(input);
	});

	test("treats Ctrl+D as EOF even when mixed with other input", async () => {
		const { input, controller, interrupt, output, terminal } = setupSecret();
		const answer = terminal.secret("API key: ", controller.signal);
		const rejected = expect(answer).rejects.toMatchObject({ message: "Login cancelled" });
		input.write("synthetic-before-\u0004synthetic-after");
		await rejected;
		expect(interrupt).toHaveBeenCalledOnce();
		expect(output.mock.calls.flat().join("")).not.toContain("synthetic-");
		expectListenersRemoved(input);
	});

	test("Ctrl+C rejects even when onInterrupt does not abort", async () => {
		const interrupt = vi.fn();
		const { input, controller, terminal } = setupSecret({ onInterrupt: interrupt });
		const answer = terminal.secret("API key: ", controller.signal);
		const rejected = expect(answer).rejects.toMatchObject({ message: "Login cancelled" });
		input.write("\u0003");
		await rejected;
		expect(interrupt).toHaveBeenCalledOnce();
		expect(controller.signal.aborted).toBe(false);
		expectListenersRemoved(input);
	});

	test("onInterrupt errors still clean up and reject with that error", async () => {
		const interruptError = new Error("synthetic interrupt failure");
		const { input, controller, terminal } = setupSecret({
			onInterrupt: () => {
				throw interruptError;
			},
		});
		const answer = terminal.secret("API key: ", controller.signal);
		input.write("\u0003");
		await expect(answer).rejects.toBe(interruptError);
		expect(controller.signal.aborted).toBe(false);
		expectListenersRemoved(input);
	});

	test("synchronous abort from onInterrupt still settles once", async () => {
		let controller!: AbortController;
		const interrupt = vi.fn(() => controller.abort());
		const setup = setupSecret({ onInterrupt: interrupt });
		controller = setup.controller;
		const answer = setup.terminal.secret("API key: ", controller.signal);
		setup.input.write("\u0003");
		await expect(answer).rejects.toMatchObject({ message: "Login cancelled" });
		expect(interrupt).toHaveBeenCalledOnce();
		expect(setup.input.setRawMode).toHaveBeenCalledTimes(2);
		expectListenersRemoved(setup.input);
	});

	test.each(["close", "end", "data", "abort"] as const)(
		"reentrant %s from onInterrupt still calls the callback once and settles",
		async (event) => {
			let input!: FakeTTY;
			let controller!: AbortController;
			const interrupt = vi.fn(() => {
				if (event === "abort") controller.abort();
				else if (event === "data") input.emit("data", Buffer.from("\n"));
				else input.emit(event);
			});
			const setup = setupSecret({ onInterrupt: interrupt });
			input = setup.input;
			controller = setup.controller;
			const answer = setup.terminal.secret("API key: ", controller.signal);
			input.write("\u0003");
			await expect(answer).rejects.toMatchObject({ message: "Login cancelled" });
			expect(interrupt).toHaveBeenCalledOnce();
			expectListenersRemoved(input);
		},
	);

	test("a throwing callback after reentrant close preserves its error", async () => {
		const interruptError = new Error("synthetic reentrant interrupt failure");
		let input!: FakeTTY;
		const interrupt = vi.fn(() => {
			input.emit("close");
			throw interruptError;
		});
		const setup = setupSecret({ onInterrupt: interrupt });
		input = setup.input;
		const answer = setup.terminal.secret("API key: ", setup.controller.signal);
		input.write("\u0003");
		await expect(answer).rejects.toBe(interruptError);
		expect(interrupt).toHaveBeenCalledOnce();
		expectListenersRemoved(input);
	});

	test("abort cleans up without reporting an interrupt", async () => {
		const interrupt = vi.fn();
		const { input, controller, terminal } = setupSecret({ onInterrupt: interrupt });
		const answer = terminal.secret("API key: ", controller.signal);
		const rejected = expect(answer).rejects.toMatchObject({ message: "Login cancelled" });
		controller.abort();
		await rejected;
		expect(interrupt).not.toHaveBeenCalled();
		expectListenersRemoved(input);
	});

	test("does not install listeners when already aborted", async () => {
		const { input, controller, terminal } = setupSecret();
		controller.abort();
		await expect(terminal.secret("API key: ", controller.signal)).rejects.toMatchObject({
			message: "Login cancelled",
		});
		expect(input.setRawMode).not.toHaveBeenCalled();
		expectListenersRemoved(input);
	});

	test("settles only once when abort and EOF race", async () => {
		const interrupt = vi.fn();
		const { input, controller, terminal } = setupSecret({ onInterrupt: interrupt });
		const answer = terminal.secret("API key: ", controller.signal);
		controller.abort();
		input.emit("close");
		await expect(answer).rejects.toMatchObject({ message: "Login cancelled" });
		expect(interrupt).not.toHaveBeenCalled();
		expect(input.setRawMode).toHaveBeenCalledTimes(2);
		expectListenersRemoved(input);
	});

	test("handles a stream error as a terminal failure", async () => {
		const streamError = new Error("synthetic stream failure");
		const interrupt = vi.fn();
		const { input, controller, terminal } = setupSecret({ onInterrupt: interrupt });
		const answer = terminal.secret("API key: ", controller.signal);
		input.emit("error", streamError);
		await expect(answer).rejects.toBe(streamError);
		expect(interrupt).not.toHaveBeenCalled();
		expectListenersRemoved(input);
	});

	test("rechecks an abort that happens during raw-mode setup", async () => {
		let aborted = false;
		const { input, controller, interrupt, terminal } = setupSecret({
			onRawMode: (mode) => {
				if (mode && !aborted) {
					aborted = true;
					controller.abort();
				}
			},
		});
		const answer = terminal.secret("API key: ", controller.signal);
		await expect(answer).rejects.toMatchObject({ message: "Login cancelled" });
		expect(interrupt).not.toHaveBeenCalled();
		expect(input.isRaw).toBe(false);
		expectListenersRemoved(input);
	});

	test("settles when cleanup operations throw and still attempts every cleanup", async () => {
		const rawError = new Error("synthetic raw restore failure");
		const { input, controller, output, terminal } = setupSecret({
			onRawMode: (mode) => {
				if (!mode) throw rawError;
			},
		});
		const answer = terminal.secret("API key: ", controller.signal);
		input.pause = vi.fn(() => {
			throw new Error("synthetic pause failure");
		}) as typeof input.pause;
		output.mockImplementation(() => {
			throw new Error("synthetic output failure");
		});
		input.write("synthetic-secret\n");
		await expect(answer).rejects.toBe(rawError);
		expectListenersRemoved(input);
		expect(input.setRawMode).toHaveBeenLastCalledWith(false);
	});

	test("attempts every listener removal when one removal throws", async () => {
		const offError = new Error("synthetic listener removal failure");
		const { input, controller, terminal } = setupSecret();
		const originalOff = input.off.bind(input);
		const off = vi.fn((...args: Parameters<typeof input.off>) => {
			const [event, listener] = args;
			originalOff(event, listener);
			if (event === "data") throw offError;
			return input;
		});
		input.off = off as typeof input.off;
		const removeAbort = vi.spyOn(controller.signal, "removeEventListener");
		const answer = terminal.secret("API key: ", controller.signal);
		input.write("synthetic-secret\n");
		await expect(answer).rejects.toBe(offError);
		expectListenersRemoved(input);
		expect(off.mock.calls.map(([event]) => event)).toEqual(["data", "end", "close", "error"]);
		expect(removeAbort).toHaveBeenCalledOnce();
	});

	test("settles when the prompt write throws and removes listeners", async () => {
		const outputError = new Error("synthetic prompt failure");
		const { input, controller, output, terminal } = setupSecret();
		output.mockImplementationOnce(() => {
			throw outputError;
		});
		const answer = terminal.secret("API key: ", controller.signal);
		await expect(answer).rejects.toBe(outputError);
		expectListenersRemoved(input);
	});
});

describe("auth terminal questions", () => {
	test("rejects and cancels the login when stdin closes before an answer", async () => {
		const { input, controller, interrupt, terminal } = setup();
		const answer = terminal.question("Enter domain: ", controller.signal);
		const rejected = expect(answer).rejects.toMatchObject({ name: "AbortError" });
		input.end();
		await rejected;
		expect(interrupt).toHaveBeenCalledOnce();
		expect(controller.signal.aborted).toBe(true);
	});

	test("normal cleanup does not cancel the login after an answer", async () => {
		const { input, controller, interrupt, terminal } = setup();
		const answer = terminal.question("Enter domain: ", controller.signal);
		input.write("example.com\n");
		await expect(answer).resolves.toBe("example.com");
		expect(interrupt).not.toHaveBeenCalled();
		expect(controller.signal.aborted).toBe(false);
	});

	test("keeps an answer delivered immediately before EOF", async () => {
		const { input, controller, interrupt, terminal } = setup();
		const answer = terminal.question("Enter domain: ", controller.signal);
		input.end("example.com\n");
		await expect(answer).resolves.toBe("example.com");
		expect(interrupt).not.toHaveBeenCalled();
	});

	test("prompt cancellation does not cancel the whole login", async () => {
		const { controller, interrupt, terminal } = setup();
		const prompt = new AbortController();
		const answer = terminal.question("Paste code: ", AbortSignal.any([controller.signal, prompt.signal]));
		const rejected = expect(answer).rejects.toMatchObject({ name: "AbortError" });
		prompt.abort();
		await rejected;
		expect(interrupt).not.toHaveBeenCalled();
		expect(controller.signal.aborted).toBe(false);
	});
});
