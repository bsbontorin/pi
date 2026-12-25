# MCP client conformance

Runs the official [MCP conformance suite](https://github.com/modelcontextprotocol/conformance) against pi's MCP client and compares the result with a committed baseline.

```bash
npm run test:mcp-conformance
```

Use `./sentry help` to find and run the `test-mcp-conformance` UUID gate for the same containerized gate used in the Alpine CI. The separate `test-mcp` gate runs the MCP package tests and does not replace conformance coverage. The gate uses `./test.sh` to isolate the home, npm cache and credentials. It needs Bash, npm and npx, and network access to fetch the pinned suite (`@modelcontextprotocol/conformance@0.2.0-alpha.11`) from the npm registry; install scripts are disabled, but transitive dependencies are not fully pinned. The suite communicates with its local scenario servers over loopback. The baseline currently records 26 failing checks: they are printed, not hidden, and a successful comparison means no regression against the baseline, not full conformance.

## How it works

For every protocol version pi speaks (`2025-03-26`, `2025-06-18`, `2025-11-25` through `initialize`, and the stateless `2026-07-28`), `run.ts` lists the suite's client scenarios and runs them one at a time. The suite starts a scenario server and runs `client.ts` against it.

`client.ts` uses the code pi runs for an HTTP server in `mcp.json`: `McpServerConnection` connects and calls tools, and `signInMcpServer` runs the OAuth sign-in that `/mcp` starts. A simulated browser fetches the authorization URL and delivers the redirect to pi's loopback callback server. When the server asks for sign-in again (for example for more scope), the simulated user signs in again, up to three times.

Every check the suite reports is compared with `baseline.json`. The extra `pi-client` check records whether `client.ts` completed the scenario. Some scenarios expect the client to give up (`auth/scope-retry-limit`), so it is baselined like the others.

The run fails when:

- any baselined check, passing or failing, is missing,
- a check fails that the baseline does not list as failing,
- a baselined scenario did not run.

Checks that started passing are reported; update the baseline to lock them in.

## Options

```bash
node packages/coding-agent/test/mcp-conformance/run.ts --mode 2025-11-25 --scenario auth/scope-step-up --verbose
node packages/coding-agent/test/mcp-conformance/run.ts --update-baseline
```

- `--mode`, `--scenario`: run a subset (repeatable).
- `--verbose`: print the suite's output, including each check and the client's log.
- `--keep-results`: keep the suite's `checks.json` and client output.
- `--update-baseline`: write the results of a full run to `baseline.json`. Review the diff; do not regenerate it to hide a regression.

## Known failures

- `elicitation-sep1034-client-defaults`: pi does not support elicitation.
- `auth/basic-cimd`: pi uses its Client ID Metadata Document on pi.dev, not the suite's `https://conformance-test.local/client-metadata.json`.
- `auth/scope-retry-limit`: `pi-client` fails by design; the server never accepts the granted scope.
- `request-metadata` and `http-standard-headers` (2026-07-28): pi sends `initialize` first and stays on the earlier revision with servers that answer it, so these servers, which speak both, get no stateless requests (`request-metadata`), and the `initialize` request has no `Mcp-Method` header (`http-standard-headers`).
- `sep-2322-client-request-state` (2026-07-28): the scenario asks for input with `elicitation/create`, which pi does not support, so the checks of retried requests fail. pi-mcp's tests cover the retries with `roots/list`.
- `auth/resource-mismatch`, `auth/iss-supported-missing`, `auth/iss-wrong-issuer`, `auth/iss-unexpected`, `auth/iss-normalized`, `auth/metadata-issuer-mismatch` (2026-07-28): `pi-client` fails by design; pi refuses the sign-in, which these scenarios check.
- `auth/authorization-server-migration` (2026-07-28): pi does not register again when the protected resource names a new authorization server (SEP-2352).
