#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type StringMap = Record<string, string>;
type JsonObject = Record<string, unknown>;

type PackageJson = JsonObject & {
	name: string;
	version: string;
	dependencies?: StringMap;
	optionalDependencies?: StringMap;
	peerDependencies?: StringMap;
	peerDependenciesMeta?: JsonObject;
	overrides?: JsonObject;
	engines?: JsonObject;
	license?: string;
	bin?: string | StringMap;
	os?: string[];
	cpu?: string[];
	libc?: string[];
};

type LockPackageEntry = JsonObject & {
	name?: string;
	version?: string;
	resolved?: string;
	dependencies?: StringMap;
	optionalDependencies?: StringMap;
	peerDependencies?: StringMap;
	peerDependenciesMeta?: JsonObject;
	dev?: boolean;
	devOptional?: boolean;
	extraneous?: boolean;
	link?: boolean;
	hasInstallScript?: boolean;
};

type RootLock = {
	lockfileVersion: number;
	packages: Record<string, LockPackageEntry>;
};

type InstallLock = {
	name: string;
	version: string;
	lockfileVersion: number;
	requires: true;
	packages: Record<string, LockPackageEntry>;
};

type ReadonlyDependencySource = Pick<PackageJson, "dependencies" | "optionalDependencies">;
type QueueItem = {
	name: string;
	sourceFrom: string;
	sourceBase?: string;
	outputBase?: string;
};
type Workspace = {
	lockPath: string;
	packageJson: PackageJson;
};
const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const codingAgentDir = join(repoRoot, "packages/coding-agent");
const outputDir = join(codingAgentDir, "install-lock");
const rootLockfilePath = join(repoRoot, "package-lock.json");
const outputPackageJsonPath = join(outputDir, "package.json");
const outputLockfilePath = join(outputDir, "package-lock.json");
const internalPackagePrefix = "@earendil-works/pi-";
const internalPackageNames = new Set(["@earendil-works/chord"]);
const installPackageName = "@earendil-works/pi-coding-agent-install";
const allowedInstallScriptPackages = new Map([
	["protobufjs@7.6.6", "postinstall only warns about protobufjs version scheme mismatches"],
]);

function readJson<T>(path: string): T {
	return JSON.parse(readFileSync(path, "utf8")) as T;
}

function packageDependencies(entry: ReadonlyDependencySource): StringMap {
	return {
		...(entry.dependencies ?? {}),
		...(entry.optionalDependencies ?? {}),
	};
}

function sortedObject(object: JsonObject): JsonObject {
	return Object.fromEntries(Object.entries(object).sort(([a], [b]) => a.localeCompare(b)));
}

function sortedPackageEntry(entry: LockPackageEntry): LockPackageEntry {
	const fieldOrder = [
		"name",
		"version",
		"resolved",
		"integrity",
		"license",
		"dependencies",
		"optionalDependencies",
		"peerDependencies",
		"peerDependenciesMeta",
		"bin",
		"engines",
		"os",
		"cpu",
		"libc",
		"optional",
		"hasInstallScript",
		"deprecated",
		"funding",
	];
	const sorted: LockPackageEntry = {};

	for (const field of fieldOrder) {
		if (entry[field] !== undefined) {
			sorted[field] = entry[field];
		}
	}
	for (const [field, value] of Object.entries(entry).sort(([a], [b]) => a.localeCompare(b))) {
		if (sorted[field] === undefined) {
			sorted[field] = value;
		}
	}
	return sorted;
}

function copyLockEntry(entry: LockPackageEntry): LockPackageEntry {
	const copied = { ...entry };
	delete copied.dev;
	delete copied.devOptional;
	delete copied.extraneous;
	delete copied.link;
	return sortedPackageEntry(copied);
}

function copyPackageJsonEntry(packageJson: PackageJson, options: { includeName: boolean }): LockPackageEntry {
	const entry: LockPackageEntry = options.includeName
		? { name: packageJson.name, version: packageJson.version }
		: { version: packageJson.version };

	for (const field of [
		"license",
		"dependencies",
		"optionalDependencies",
		"peerDependencies",
		"peerDependenciesMeta",
		"bin",
		"engines",
		"os",
		"cpu",
		"libc",
	] as const) {
		const value = (packageJson as JsonObject)[field];
		if (value !== undefined) {
			(entry as JsonObject)[field] = value;
		}
	}

	return sortedPackageEntry(entry);
}

function packageNameFromLockPath(lockPath: string): string | undefined {
	const marker = "node_modules/";
	const index = lockPath.lastIndexOf(marker);
	if (index === -1) {
		return undefined;
	}

	const parts = lockPath.slice(index + marker.length).split("/");
	if (parts[0]?.startsWith("@")) {
		return `${parts[0]}/${parts[1]}`;
	}
	return parts[0];
}

function registryTarballUrl(packageName: string, version: string): string {
	const tarballName = packageName.startsWith("@") ? packageName.split("/")[1] : packageName;
	return `https://registry.npmjs.org/${packageName}/-/${tarballName}-${version}.tgz`;
}

function isExactVersionSpec(spec: string): boolean {
	return /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(spec);
}

function getInternalWorkspaces(lockPackages: Record<string, LockPackageEntry>): Map<string, Workspace> {
	const workspaces = new Map<string, Workspace>();

	for (const [lockPath, entry] of Object.entries(lockPackages)) {
		if (!lockPath.startsWith("packages/") || lockPath.includes("/node_modules/") || !entry.name || !entry.version) {
			continue;
		}
		if (!entry.name.startsWith(internalPackagePrefix) && !internalPackageNames.has(entry.name)) {
			continue;
		}

		workspaces.set(entry.name, {
			lockPath,
			packageJson: readJson<PackageJson>(join(repoRoot, lockPath, "package.json")),
		});
	}

	return workspaces;
}

function resolveExternalDependency(
	lockPackages: Record<string, LockPackageEntry>,
	packageName: string,
	fromLockPath: string,
): string {
	const candidateDirs: string[] = [];
	let current = fromLockPath;

	while (current) {
		candidateDirs.push(current);
		const parent = posix.dirname(current);
		if (parent === "." || parent === current) {
			break;
		}
		current = parent;
	}
	candidateDirs.push("");

	const tried = new Set<string>();
	for (const directory of candidateDirs) {
		const candidate = directory ? `${directory}/node_modules/${packageName}` : `node_modules/${packageName}`;
		if (tried.has(candidate)) {
			continue;
		}
		tried.add(candidate);

		const entry = lockPackages[candidate];
		if (entry && !entry.link) {
			return candidate;
		}
	}

	const suffix = `node_modules/${packageName}`;
	const matches = Object.entries(lockPackages)
		.filter(([lockPath, entry]) => !entry.link && (lockPath === suffix || lockPath.endsWith(`/${suffix}`)))
		.map(([lockPath]) => lockPath);

	if (matches.length === 1) {
		return matches[0];
	}

	throw new Error(
		`Cannot resolve ${packageName} from ${fromLockPath || "root"}. ` +
			(matches.length > 1 ? `Matches: ${matches.join(", ")}` : "No matching lockfile entry found."),
	);
}

function addInternalWorkspace(
	installLockPackages: Record<string, LockPackageEntry>,
	addedPaths: Set<string>,
	queue: QueueItem[],
	name: string,
	workspace: Workspace,
): void {
	const packageJson = workspace.packageJson;
	const outputPath = `node_modules/${name}`;
	const entry = copyPackageJsonEntry(packageJson, { includeName: false });
	entry.resolved = registryTarballUrl(name, packageJson.version);

	installLockPackages[outputPath] = sortedPackageEntry(entry);
	addedPaths.add(outputPath);

	for (const dependencyName of Object.keys(packageDependencies(packageJson))) {
		queue.push({
			name: dependencyName,
			sourceFrom: workspace.lockPath,
			sourceBase: workspace.lockPath,
			outputBase: outputPath,
		});
	}
}

function addExternalPackage(
	lockPackages: Record<string, LockPackageEntry>,
	installLockPackages: Record<string, LockPackageEntry>,
	addedPaths: Set<string>,
	queue: QueueItem[],
	item: QueueItem,
): void {
	const sourceLockPath = resolveExternalDependency(lockPackages, item.name, item.sourceFrom);
	const outputLockPath =
		item.sourceBase && sourceLockPath.startsWith(`${item.sourceBase}/`)
			? [item.outputBase, sourceLockPath.slice(item.sourceBase.length + 1)].filter(Boolean).join("/")
			: sourceLockPath;
	if (addedPaths.has(outputLockPath)) {
		return;
	}

	const entry = lockPackages[sourceLockPath];
	if (!entry) {
		throw new Error(`Resolved lockfile entry ${sourceLockPath} is missing`);
	}
	installLockPackages[outputLockPath] = copyLockEntry(entry);
	addedPaths.add(outputLockPath);

	for (const dependencyName of Object.keys(packageDependencies(entry))) {
		queue.push({
			name: dependencyName,
			sourceFrom: sourceLockPath,
			sourceBase: item.sourceBase,
			outputBase: item.outputBase,
		});
	}
}

function createInstallerPackageJson(codingAgentPackage: PackageJson): PackageJson {
	const packageJson: PackageJson = {
		name: installPackageName,
		version: codingAgentPackage.version,
		private: true,
		description: "Lockfile root used by the Pi installer and updater.",
		dependencies: {
			[codingAgentPackage.name]: codingAgentPackage.version,
		},
	};
	if (codingAgentPackage.overrides) {
		packageJson.overrides = codingAgentPackage.overrides;
	}
	if (codingAgentPackage.engines) {
		packageJson.engines = codingAgentPackage.engines;
	}
	return packageJson;
}

function createRootLockEntry(installerPackageJson: PackageJson): LockPackageEntry {
	const entry: LockPackageEntry = {
		name: installerPackageJson.name,
		version: installerPackageJson.version,
		dependencies: installerPackageJson.dependencies,
	};
	if (installerPackageJson.engines) {
		entry.engines = installerPackageJson.engines;
	}
	return sortedPackageEntry(entry);
}

function sameStringMap(left: StringMap | undefined, right: StringMap | undefined): boolean {
	const leftEntries = Object.entries(left ?? {});
	const rightEntries = Object.entries(right ?? {});
	if (leftEntries.length !== rightEntries.length) {
		return false;
	}
	return leftEntries.every(([name, version]) => right?.[name] === version);
}

function validateGeneratedFiles(
	installerPackageJson: PackageJson,
	installLock: InstallLock,
	internalNames: Set<string>,
): void {
	const errors: string[] = [];
	const rootEntry = installLock.packages[""];
	const includedPackageNames = new Set<string>();
	const seenAllowedInstallScriptPackages = new Set<string>();

	if (installLock.lockfileVersion !== 3) {
		errors.push("package-lock.json must use lockfileVersion 3");
	}
	if (installLock.name !== installerPackageJson.name) {
		errors.push(`lockfile name ${installLock.name} does not match package.json name ${installerPackageJson.name}`);
	}
	if (installLock.version !== installerPackageJson.version) {
		errors.push(
			`lockfile version ${installLock.version} does not match package.json version ${installerPackageJson.version}`,
		);
	}
	if (!sameStringMap(rootEntry?.dependencies, installerPackageJson.dependencies)) {
		errors.push("lockfile root dependencies do not match package.json dependencies");
	}

	for (const [lockPath, entry] of Object.entries(installLock.packages)) {
		const packageName = packageNameFromLockPath(lockPath);
		if (packageName) {
			includedPackageNames.add(packageName);
		}
		if (entry.link) {
			errors.push(`${lockPath} is a link entry`);
		}
		if (typeof entry.resolved === "string" && /^(file:|link:|workspace:|\.\.?\/|\/)/.test(entry.resolved)) {
			errors.push(`${lockPath} has a local resolved value: ${entry.resolved}`);
		}
		if (entry.dev || entry.devOptional || entry.extraneous) {
			errors.push(`${lockPath || "root"} contains dev/extraneous metadata`);
		}
		if (
			packageName !== undefined &&
			(packageName.startsWith(internalPackagePrefix) || internalPackageNames.has(packageName)) &&
			entry.version !== installerPackageJson.version
		) {
			errors.push(
				`${lockPath} internal package version ${entry.version} does not match ${installerPackageJson.version}`,
			);
		}
		if (entry.hasInstallScript) {
			if (!packageName || !entry.version) {
				errors.push(`${lockPath || "root"} has install scripts but no package name/version`);
			} else {
				const packageId = `${packageName}@${entry.version}`;
				if (allowedInstallScriptPackages.has(packageId)) {
					seenAllowedInstallScriptPackages.add(packageId);
				} else {
					errors.push(
						`${lockPath} has install scripts (${packageId}). Review it and add it to allowedInstallScriptPackages if intentional.`,
					);
				}
			}
		}
	}

	for (const packageId of allowedInstallScriptPackages.keys()) {
		if (!seenAllowedInstallScriptPackages.has(packageId)) {
			errors.push(`allowed install-script package ${packageId} is no longer present; remove it from the allowlist`);
		}
	}

	for (const name of internalNames) {
		if (!includedPackageNames.has(name)) {
			errors.push(`internal dependency ${name} is missing`);
		}
	}

	for (const [lockPath, entry] of Object.entries(installLock.packages)) {
		for (const [dependencyName, dependencySpec] of Object.entries(packageDependencies(entry))) {
			let dependencyLockPath: string;
			try {
				dependencyLockPath = resolveExternalDependency(installLock.packages, dependencyName, lockPath);
			} catch {
				errors.push(`${lockPath || "root"} dependency ${dependencyName} is missing`);
				continue;
			}

			const dependencyEntry = installLock.packages[dependencyLockPath];
			if (!dependencyEntry?.version) {
				errors.push(`${lockPath || "root"} dependency ${dependencyName} has no version`);
				continue;
			}
			if (isExactVersionSpec(dependencySpec) && dependencyEntry.version !== dependencySpec) {
				errors.push(
					`${lockPath || "root"} dependency ${dependencyName}@${dependencySpec} resolves to ${dependencyEntry.version}`,
				);
			}
		}
	}

	if (errors.length > 0) {
		throw new Error(
			`Generated installer lock failed validation:\n${errors.map((error) => `  - ${error}`).join("\n")}`,
		);
	}
}

function generateInstallLock(): { installerPackageJson: PackageJson; installLock: InstallLock } {
	const rootLock = readJson<RootLock>(rootLockfilePath);
	if (rootLock.lockfileVersion !== 3 || !rootLock.packages) {
		throw new Error("package-lock.json must be lockfileVersion 3 and contain a packages map");
	}

	const lockPackages = rootLock.packages;
	const codingAgentPackage = readJson<PackageJson>(join(codingAgentDir, "package.json"));
	const installerPackageJson = createInstallerPackageJson(codingAgentPackage);
	const internalWorkspaces = getInternalWorkspaces(lockPackages);
	const installLockPackages: Record<string, LockPackageEntry> = {
		"": createRootLockEntry(installerPackageJson),
	};
	const addedPaths = new Set([""]);
	const internalNames = new Set<string>();
	const queue: QueueItem[] = Object.keys(packageDependencies(installerPackageJson)).map((name) => ({
		name,
		sourceFrom: "",
	}));

	while (queue.length > 0) {
		const item = queue.shift();
		if (!item) {
			break;
		}

		const workspace = internalWorkspaces.get(item.name);
		if (workspace) {
			const outputPath = `node_modules/${item.name}`;
			internalNames.add(item.name);
			if (!addedPaths.has(outputPath)) {
				addInternalWorkspace(installLockPackages, addedPaths, queue, item.name, workspace);
			}
			continue;
		}

		addExternalPackage(lockPackages, installLockPackages, addedPaths, queue, item);
	}

	const installLock: InstallLock = {
		name: installerPackageJson.name,
		version: installerPackageJson.version,
		lockfileVersion: 3,
		requires: true,
		packages: sortedObject(installLockPackages) as Record<string, LockPackageEntry>,
	};

	validateGeneratedFiles(installerPackageJson, installLock, internalNames);
	return { installerPackageJson, installLock };
}

export function run(argv: readonly string[] = process.argv.slice(2)): void {
	const args = new Set(argv);
	const checkOnly = args.has("--check");

	for (const arg of args) {
		if (arg !== "--check") {
			console.error(`Unknown argument: ${arg}`);
			process.exit(1);
		}
	}

	const { installerPackageJson, installLock } = generateInstallLock();
	const packageJsonContent = `${JSON.stringify(installerPackageJson, null, "\t")}\n`;
	const packageLockContent = `${JSON.stringify(installLock, null, "\t")}\n`;

	if (checkOnly) {
		if (!existsSync(outputPackageJsonPath) || !existsSync(outputLockfilePath)) {
			console.error("packages/coding-agent/install-lock is missing generated files.");
			console.error("Run: npm run install-lock:coding-agent");
			process.exit(1);
		}
		const currentPackageJson = readFileSync(outputPackageJsonPath, "utf8");
		const currentLockfile = readFileSync(outputLockfilePath, "utf8");
		if (currentPackageJson !== packageJsonContent || currentLockfile !== packageLockContent) {
			console.error("packages/coding-agent/install-lock is out of date.");
			console.error("Run: npm run install-lock:coding-agent");
			process.exit(1);
		}
		console.log("packages/coding-agent/install-lock is up to date.");
		return;
	}

	mkdirSync(outputDir, { recursive: true });
	writeFileSync(outputPackageJsonPath, packageJsonContent);
	writeFileSync(outputLockfilePath, packageLockContent);
	const packageCount = Object.keys(installLock.packages).length - 1;
	const platformPackageCount = Object.values(installLock.packages).filter(
		(entry) => entry.os || entry.cpu || entry.libc,
	).length;
	console.log(
		`Wrote packages/coding-agent/install-lock/package.json and package-lock.json (${packageCount} packages, ${platformPackageCount} platform-specific).`,
	);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		run();
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
