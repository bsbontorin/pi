import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The coding-agent suite verifies real filesystem permission errors. Root with
// DAC override capabilities bypasses chmod and invalidates those assertions.
const dir = mkdtempSync(join(tmpdir(), "pi-test-permissions-"));
const file = join(dir, "file");

function expectDenied(description, operation) {
	let denied = false;
	try {
		operation();
	} catch (error) {
		if (error.code !== "EACCES") throw error;
		denied = true;
	}
	if (!denied) throw new Error(`Filesystem permissions do not deny ${description}; cannot run permission tests reliably`);
}

try {
	writeFileSync(file, "test");
	chmodSync(file, 0o444);
	expectDenied("writing a read-only file", () => writeFileSync(file, "unexpected"));
	chmodSync(file, 0o222);
	expectDenied("reading a write-only file", () => readFileSync(file));
	chmodSync(dir, 0o000);
	expectDenied("listing an inaccessible directory", () => readdirSync(dir));
} finally {
	chmodSync(dir, 0o700);
	rmSync(dir, { recursive: true, force: true });
}
