// Starts a helper, then keeps running so process-tree shutdown can be tested.
import { spawn } from "node:child_process";

const helper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
	stdio: "ignore",
});
console.error(`helper ${helper.pid}`);
helper.unref();
setInterval(() => {}, 1000);
