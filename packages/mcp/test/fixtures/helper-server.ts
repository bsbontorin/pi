// Starts a helper, then keeps running so process-tree shutdown can be tested.
import { type ChildProcess, type SpawnOptions, spawn } from "node:child_process";

const options: SpawnOptions = { stdio: "ignore" };
const helper: ChildProcess = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], options);
console.error(`helper ${helper.pid}`);
helper.unref();
setInterval(() => {}, 1000);
