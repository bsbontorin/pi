const { createHash } = require("node:crypto");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");

type ClipboardValue = string | Buffer | null | undefined;

interface ClipboardHelper {
	[method: string]: () => Promise<ClipboardValue>;
}

interface ReaderResult {
	ok: boolean;
	value?: string | null;
	unavailable?: boolean;
	length?: number;
	hash?: string;
	error?: string;
}

(async () => {
	let ticks = 0;
	const timer = setInterval(() => ticks++, 10);
	const started = performance.now();
	try {
		const helper = require(process.argv[2] as string) as ClipboardHelper;
		const pending = helper[process.argv[3] as string]();
		assert.ok(pending instanceof Promise, "Native reads must return promises");
		const value = await pending;
		const bytes = typeof value === "string" || Buffer.isBuffer(value) ? Buffer.from(value) : undefined;
		const result: ReaderResult = {
			ok: true,
			value: value === null || (typeof value === "string" && value.length <= 100) ? value : undefined,
			unavailable: value === undefined || undefined,
			length: bytes?.length,
			hash: bytes && createHash("sha256").update(bytes).digest("hex"),
		};
		console.log(JSON.stringify(result));
	} catch (error) {
		console.log(JSON.stringify({ ok: false, error: String(error) } satisfies ReaderResult));
	} finally {
		clearInterval(timer);
		if (performance.now() - started > 200) assert.ok(ticks > 5, "Clipboard I/O must not block the JS event loop");
		// Check before Node exits: process exit must not hide a leaked child or zombie.
		assert.equal(readFileSync(`/proc/self/task/${process.pid}/children`, "utf8").trim(), "");
	}
})().catch((error: unknown) => {
	console.error(error);
	process.exitCode = 1;
});
