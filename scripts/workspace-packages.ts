import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Non-private packages in the direct subfolders of `root`, the `packages/*` workspaces.
 * Nested directories are not searched, so build output is not mistaken for a package.
 */
interface WorkspaceManifest {
	name: string;
	version: string;
	private?: boolean;
}

export function getPublicWorkspacePackages(root = "packages"): { directory: string; name: string; version: string }[] {
	return readdirSync(root, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, "package.json")))
		.map((entry) => join(root, entry.name))
		.sort()
		.map((directory) => ({
			directory,
			...(JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as WorkspaceManifest),
		}))
		.filter((pkg) => pkg.private !== true)
		.map(({ directory, name, version }) => ({ directory, name, version }));
}
