// A host that starts helper-server.ts, prints the helper's pid once known, then exits without closing the transport.
import { fileURLToPath } from "node:url";
import { StdioTransport } from "../../src/transports/stdio.ts";

const server: string = fileURLToPath(new URL("./helper-server.ts", import.meta.url));
const transport = new StdioTransport({
	command: process.execPath,
	args: [server],
	onStderr: (chunk: string) => {
		const match = /helper (\d+)/.exec(chunk);
		if (!match) return;
		console.log(`helper ${match[1]}`);
		process.exit(0);
	},
});
await transport.start();
