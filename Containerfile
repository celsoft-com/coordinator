# Every test on Linux: the tools mise.toml pins, git and ps, and Playwright's own Chromium, since Google ships no Chrome for
# Linux on ARM. `mise run test-linux` builds it and runs the tests in it against a checkout's files; CI can run it the same way.
FROM docker.io/library/debian:bookworm-slim

RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates curl git procps zsh \
	&& rm -rf /var/lib/apt/lists/*

ENV MISE_DATA_DIR=/mise MISE_YES=1 PATH=/mise/shims:/root/.local/bin:$PATH
RUN curl -fsSL https://mise.run | sh

WORKDIR /work
COPY mise.toml ./
RUN mise trust && mise install

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --silent && pnpm exec playwright install --with-deps chromium

ENV TEST_BROWSER=chromium
