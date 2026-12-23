# Run Pi in an Alpine container

A container can limit the files, credentials and network services available to
Pi and its tools. It does not automatically make untrusted code safe. See
[Security](security.md) for the trust model.

The example below builds this checkout inside the same digest-pinned Alpine image
used by `sentry`. It requires Docker and a `linux/amd64` host or emulation.
Replace `/absolute/path/to/project` with the project Pi should work on:

```sh
docker run --rm -it --platform linux/amd64 \
  -e ANTHROPIC_API_KEY \
  -v "$PWD:/opt/pi" \
  -v "/absolute/path/to/project:/work" \
  -w /work \
  node:26.13.1-alpine3.23@sha256:39d8c143e60e99ae98f014bebea1e72fc96d3c9bdf9504bc3a27af5c05bfa39f \
  sh
```

In the container, install build dependencies and build the mounted checkout:

```sh
apk add --no-cache bash git ripgrep fd icu-data-full build-base libxcb-dev procps
cd /opt/pi
npm ci --ignore-scripts
npm run build
cd /work
node /opt/pi/packages/coding-agent/dist/bundle/cli.js
```

Pass only the credentials needed by the provider you intend to use; the example
passes `ANTHROPIC_API_KEY` from the host. The container is removed on exit, so
container-local configuration and sessions do not persist unless explicitly
mounted. For build and check commands, see the [repository README](../../../README.md).

## Boundaries and risks

- Both mounts above are writable. Pi and any commands it runs can modify them.
- `npm ci` replaces the checkout's `node_modules`; generated files may be owned
  by the container user and can affect subsequent host builds.
- Environment variables passed to the container are visible to processes inside
  it. Do not pass credentials that those processes should not access.
- Network access is enabled by default. A container can contact external
  services unless its network is restricted.
- Extensions and `!` shell commands run inside the container with the same
  access as Pi. Do not mount the host's Pi configuration or SSH keys unless
  access to those credentials is intended.
