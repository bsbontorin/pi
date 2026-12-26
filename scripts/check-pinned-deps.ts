import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dependencySections = ["dependencies", "devDependencies", "optionalDependencies"] as const;
const exactVersionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ignoredDirectories = new Set([".git", "dist", "node_modules"]);
const packageJsonFiles: string[] = [];

function collectPackageJsonFiles(directory: string): void {
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			if (!ignoredDirectories.has(entry.name)) {
				collectPackageJsonFiles(join(directory, entry.name));
			}
			continue;
		}

		if (entry.isFile() && entry.name === "package.json") {
			packageJsonFiles.push(join(directory, entry.name));
		}
	}
}

function isNonRegistrySpecifier(specifier: string): boolean {
	return /^(?:workspace:|file:|link:|portal:|git\+|github:|git:|https?:|ssh:|git:\/\/)/.test(specifier);
}

function getVersionSpecifier(specifier: string): string {
	if (!specifier.startsWith("npm:")) return specifier;
	const aliasTarget = specifier.slice("npm:".length);
	const versionSeparator = aliasTarget.lastIndexOf("@");
	if (versionSeparator <= 0) return specifier;
	return aliasTarget.slice(versionSeparator + 1);
}

const failures: string[] = [];

collectPackageJsonFiles(".");

for (const file of packageJsonFiles.sort()) {
	const packageJson: unknown = JSON.parse(readFileSync(file, "utf8"));
	if (typeof packageJson !== "object" || packageJson === null || Array.isArray(packageJson)) {
		throw new Error(`${file}: package manifest must be an object`);
	}
	const manifest = packageJson as Record<string, unknown>;

	for (const section of dependencySections) {
		const dependencies = manifest[section];
		if (dependencies === undefined || dependencies === null) continue;
		if (typeof dependencies !== "object" || Array.isArray(dependencies)) {
			throw new Error(`${file}: ${section} must be an object`);
		}

		for (const [name, specifier] of Object.entries(dependencies)) {
			if (typeof specifier !== "string") {
				failures.push(`${file}: ${section}.${name} must be pinned, found ${String(specifier)}`);
				continue;
			}
			if (isNonRegistrySpecifier(specifier)) continue;
			if (exactVersionPattern.test(getVersionSpecifier(specifier))) continue;
			failures.push(`${file}: ${section}.${name} must be pinned, found ${specifier}`);
		}
	}
}

if (failures.length > 0) {
	console.error("Direct registry dependencies must use exact versions:");
	for (const failure of failures) console.error(`  ${failure}`);
	process.exit(1);
}
