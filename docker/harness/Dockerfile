# The harness image for long-lived coding workspaces: Node.js with git, so generated code and tests
# can run `git init`, `git commit`, `node --test` and `git bundle create`. The container runs with no
# network, so nothing can be installed at run time; everything is installed here, at build time.
#
# Build with `mise run harness:build` (image name agentic-ai-harness:local).
#
# The base image is pinned by digest (the multi-arch index of node:26-slim, resolved 2026-12-17).
FROM node:26-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818

RUN apt-get update \
    && apt-get install --yes --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*

# A numeric non-root user (the provider runs the container as 10001:10001). The work volume is
# mounted at /work; the base image's own `node` user (uid 1000) is not used.
RUN groupadd --gid 10001 harness \
    && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /work/.home --shell /usr/sbin/nologin harness \
    && mkdir /work \
    && chown 10001:10001 /work

USER 10001:10001
WORKDIR /work
CMD ["node"]
