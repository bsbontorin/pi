import { openBrowser } from "../utils/open-browser.ts";
import { questionTerminal } from "../utils/terminal-question.ts";

/** Output shared by the terminal authentication commands. */
export interface AuthOutput {
	write(line: string): void;
	error(line: string): void;
}

/** Line-based terminal I/O for `pi auth login`. Prompts reject when `signal` aborts. */
export interface LoginTerminal extends AuthOutput {
	/** Whether stdin and stdout are a terminal; login prompts need one. */
	interactive: boolean;
	question(message: string, signal: AbortSignal): Promise<string>;
	/** Read a line without echoing it. */
	secret(message: string, signal: AbortSignal): Promise<string>;
	openUrl(url: string): void;
}

/** Terminal I/O on stdin and stdout. `onInterrupt` runs on Ctrl+C, EOF, or close; caller aborts do not invoke it. */
export function createProcessLoginTerminal(onInterrupt: () => void): LoginTerminal {
	return {
		interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
		write: (line) => process.stdout.write(`${line}\n`),
		error: (line) => process.stderr.write(`${line}\n`),
		question: (message, signal) => questionTerminal(message, { signal, output: process.stdout, onInterrupt }),
		secret: (message, signal) => readSecret(message, signal, onInterrupt),
		openUrl: openBrowser,
	};
}

function readSecret(message: string, signal: AbortSignal, onInterrupt: () => void): Promise<string> {
	const stdin = process.stdin;
	const initialRaw = stdin.isRaw;
	const initialFlowing = stdin.readableFlowing;
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(new Error("Login cancelled"));
			return;
		}

		let value = "";
		let settled = false;
		let interrupting = false;
		let listenersRegistered = false;

		const tryCleanup = (): unknown => {
			let firstError: unknown;
			const attempt = (operation: () => void) => {
				try {
					operation();
				} catch (error: unknown) {
					firstError ??= error;
				}
			};

			if (listenersRegistered) {
				attempt(() => stdin.off("data", onData));
				attempt(() => stdin.off("end", onEnd));
				attempt(() => stdin.off("close", onClose));
				attempt(() => stdin.off("error", onError));
				attempt(() => signal.removeEventListener("abort", onAbort));
				listenersRegistered = false;
			}
			attempt(() => {
				if (stdin.isRaw !== initialRaw) stdin.setRawMode(initialRaw);
			});
			attempt(() => {
				if (initialFlowing === true) {
					stdin.resume();
				} else {
					// Node exposes no public API to restore readableFlowing === null after entering flowing mode.
					stdin.pause();
				}
			});
			attempt(() => process.stdout.write("\n"));
			return firstError;
		};

		const settleSuccess = () => {
			if (settled || interrupting) return;
			settled = true;
			const cleanupError = tryCleanup();
			if (cleanupError) reject(cleanupError);
			else resolve(value);
		};
		const settleFailure = (error: unknown, force = false) => {
			if (settled || (interrupting && !force)) return;
			settled = true;
			tryCleanup();
			reject(error);
		};
		const onAbort = () => settleFailure(new Error("Login cancelled"));
		const interrupt = () => {
			if (settled || interrupting) return;
			// Mark finalization before calling user code: onInterrupt may synchronously emit stdin events.
			interrupting = true;
			let interruptError: unknown;
			try {
				onInterrupt();
			} catch (error: unknown) {
				interruptError = error;
			}
			settleFailure(interruptError ?? new Error("Login cancelled"), true);
		};
		const onEnd = interrupt;
		const onClose = interrupt;
		const onError = (error: unknown) => settleFailure(error);
		const onData = (data: Buffer) => {
			const chunk = data.toString("utf8");
			// Ignore escape sequences such as arrow keys.
			if (chunk.startsWith("\u001b")) return;
			for (const char of chunk) {
				if (char === "\r" || char === "\n") {
					settleSuccess();
					return;
				}
				if (char === "\u0003" || char === "\u0004") {
					interrupt();
					return;
				}
				if (char === "\u007f" || char === "\b") {
					value = Array.from(value).slice(0, -1).join("");
				} else if (char >= " ") {
					value += char;
				}
			}
		};

		try {
			listenersRegistered = true;
			stdin.on("data", onData);
			stdin.on("end", onEnd);
			stdin.on("close", onClose);
			stdin.on("error", onError);
			signal.addEventListener("abort", onAbort, { once: true });
			if (signal.aborted) {
				onAbort();
				return;
			}
			process.stdout.write(message);
			if (settled) return;
			if (!initialRaw) stdin.setRawMode(true);
			if (settled) return;
			stdin.resume();
			if (signal.aborted) onAbort();
		} catch (error: unknown) {
			settleFailure(error);
		}
	});
}
