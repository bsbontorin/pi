import { execFileSync } from "node:child_process";

export function execNpmSync(args, options = {}) {
	return execFileSync("npm", args, options);
}
