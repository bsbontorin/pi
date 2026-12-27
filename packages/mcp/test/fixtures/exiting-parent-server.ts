import { type ChildProcess, spawn } from "node:child_process";

if (process.argv[2] === "--helper") {
	setInterval(() => {}, 1000);
} else {
	const helper: ChildProcess = spawn(process.execPath, [import.meta.filename, "--helper"], {
		stdio: ["ignore", "inherit", "inherit"],
	});
	console.error(`helper ${helper.pid}`);
	helper.unref();
	process.exit(0);
}
