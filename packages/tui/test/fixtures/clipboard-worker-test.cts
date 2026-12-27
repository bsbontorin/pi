import type * as Assert from "node:assert/strict";
import type { once as onceFunction } from "node:events";
import type * as FsPromises from "node:fs/promises";
import type * as TimersPromises from "node:timers/promises";
import type * as WorkerThreads from "node:worker_threads";

const assert: typeof Assert = require("node:assert/strict");
const { once }: { once: typeof onceFunction } = require("node:events");
const { readFile } = require("node:fs/promises") as typeof FsPromises;
const { setTimeout: delay } = require("node:timers/promises") as typeof TimersPromises;
const { isMainThread, parentPort, Worker, workerData } = require("node:worker_threads") as typeof WorkerThreads;

interface ClipboardHelper {
	getText(): Promise<string | undefined>;
	getImage(): Promise<Buffer | undefined>;
	release(): undefined;
	state(): string;
}

async function waitFor(predicate: () => boolean): Promise<void> {
	const deadline = performance.now() + 5000;
	while (!predicate()) {
		assert.ok(performance.now() < deadline, "Timed out waiting for the private reader");
		await delay(10);
	}
}

(async () => {
	if (!isMainThread) {
		const helper = require(workerData as string) as ClipboardHelper;
		void helper.getText();
		await waitFor(() => helper.state().startsWith("1,"));
		parentPort!.postMessage("reading");
		return;
	}
	const [addon, mode] = process.argv.slice(2);
	if (mode === "worker-exit") {
		// The originating environment unloads while its private callback still waits.
		const worker = new Worker(__filename, { workerData: addon });
		await once(worker, "message");
		await worker.terminate();
		const helper = require(addon as string) as ClipboardHelper;
		assert.equal(helper.state(), "1,1,1", "The detached operation survives environment teardown");
		helper.release();
		await waitFor(() => helper.state() === "1,0,0");
		assert.equal(await helper.getText(), "text");
		console.log("passed");
		return;
	}
	const helper = require(addon as string) as ClipboardHelper;
	const started = performance.now();
	const pending = helper.getText();
	await waitFor(() => helper.state().startsWith("1,"));
	if (mode === "process-exit") {
		assert.equal(await pending, undefined);
		console.log("passed");
		return; // The private callback never finishes; Node must still exit naturally.
	}
	const concurrentStarted = performance.now();
	const concurrent = Array.from({ length: 20 }, (_, index) => (index % 2 ? helper.getText() : helper.getImage()));
	// With UV_THREADPOOL_SIZE=2, a second blocked native task would delay this read.
	await readFile(__filename);
	assert.deepEqual(await Promise.all(concurrent), Array(20).fill(undefined));
	assert.ok(performance.now() - concurrentStarted < 1500, "Concurrent reads and filesystem I/O must remain available");
	assert.equal(await pending, undefined);
	assert.ok(performance.now() - started < 4500, "The shared worker must leave its bounded wait");
	assert.equal(helper.state(), "1,1,1", "Only one private reader may remain blocked");
	assert.equal(await helper.getImage(), undefined);
	assert.equal(helper.state(), "1,1,1", "Another request must not start another private reader");
	helper.release();
	await waitFor(() => helper.state() === "1,0,0");
	assert.equal(await helper.getText(), "text");
	assert.deepEqual(await helper.getImage(), Buffer.from("text"));
	assert.equal(helper.state(), "3,0,0", "Late and successful results must all be freed");
	console.log("passed");
})().catch((error: unknown) => {
	console.error(error);
	process.exitCode = 1;
});
