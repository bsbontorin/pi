import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

type PackageManifest = {
	scripts?: Record<string, string | undefined>;
};

const packagesDir = fileURLToPath(new URL("../packages/", import.meta.url));

test("workspace packages do not define publication lifecycle hooks", () => {
	const manifests = readdirSync(packagesDir, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => join(packagesDir, entry.name, "package.json"))
		.filter(existsSync);
	assert.ok(manifests.length > 0, "no workspace packages found");
	for (const path of manifests) {
		const manifest = JSON.parse(readFileSync(path, "utf8")) as PackageManifest;
		for (const hook of ["prepublishOnly", "prepublish", "publish", "postpublish"]) {
			assert.equal(manifest.scripts?.[hook], undefined, `${path} defines ${hook}`);
		}
	}
});
