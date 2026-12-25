# Pi on Alpine Linux

This fork contains the Pi CLI and the libraries needed to run it on Alpine Linux.
It does not publish releases or deploy to external services. The `main` branch
remains the upstream mirror; fork changes target the branch named by the GitHub
repository variable `TARGET`.

## Build and run

Install Node.js 22.19 or newer and the Alpine build dependencies:

```sh
apk add nodejs npm git bash ripgrep fd icu-data-full build-base libxcb-dev procps
npm ci --ignore-scripts
npm run build
node packages/coding-agent/dist/bundle/cli.js --version
```

Start `node /path/to/pi/packages/coding-agent/dist/bundle/cli.js` in the project
on which you want to work. Using an AI model requires credentials and access to
the selected provider.

When refreshing dependencies, run `npm install --package-lock-only --ignore-scripts`
followed by `node scripts/alpine-lock.mjs --write` and
`node scripts/generate-coding-agent-install-lock.mjs`. The Alpine lock filter
removes incompatible optional packages, their optional dependency edges and
extraneous entries; `npm ci` continues to verify and install the remaining locked
packages.

## Pipeline

Install Docker, start its daemon, then run from this checkout:

```sh
./sentry --build
./sentry --check
./sentry --test-scripts
./sentry --test-tui
./sentry --test-agent
./sentry --test-agent-core
./sentry --test-ai
./sentry --test-codemode
./sentry --test-mcp
./sentry --test-mcp-conformance
./sentry --test-schema
./sentry --test-telemetry
```

`--test-agent` tests the coding agent; `--test-agent-core` tests the agent-core library.
`--test-ai` uses `./test.sh` to isolate credentials and disable local model probes; tests requiring credentials are skipped.
`--test-mcp-conformance` separately runs the official MCP client conformance suite in an isolated home without credentials. It requires npm registry access to fetch the pinned suite; its transitive dependencies are not fully pinned. The committed baseline contains 26 known failing checks: they remain visible, and regressions fail the gate. See the [conformance README](packages/coding-agent/test/mcp-conformance/README.md).
The container enables GitHub Actions test annotations both locally and in CI so failures include test details.
`--test-agent` isolates credentials and drops root's filesystem permission-bypass capabilities; it verifies that permission-denied tests can run before starting Vitest.
Each command invokes the same file and commands as its namesake GitHub Actions
job. Each job installs the dependencies and builds in the same digest-pinned
`node:26.13.1-alpine3.23` image for `linux/amd64`. On another CPU architecture
Docker must be able to emulate `linux/amd64`. `npm ci` replaces this checkout's
`node_modules`; generated files may be owned by the user running Docker's container.

The GitHub jobs for CodeQL, contributor permissions and PR metadata are separate:
they depend on GitHub's services and the actual pull request, so these commands
do not claim to reproduce or approve them. Local success is not a guarantee of
GitHub success: the PR merge commit, repository settings, service availability,
and dependencies may change. Run the command again after changing the source.

See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) for development
notes.

## License

MIT
