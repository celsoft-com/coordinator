# Every test on Linux: the tools mise.toml pins, git, ps, python3 (for skills' scripts), and Playwright's own Chromium, since
# Google ships no Chrome for Linux on ARM. `mise run test-linux` builds it and runs the tests in it against a checkout's files;
# CI can run it the same way.
# Trixie for git 2.41 or newer; a user of its own, since the package test refuses a bundle naming the home it was built in.
FROM docker.io/library/debian:trixie-slim
# Every layer carries this label, so `test-linux` can remove its own old images, left untagged by each rebuild.
LABEL coordinator.test-linux=true

RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates curl git procps python3 zsh \
	&& rm -rf /var/lib/apt/lists/*

ENV MISE_DATA_DIR=/mise MISE_YES=1 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright npm_config_store_dir=/pnpm-store \
	PATH=/mise/shims:/usr/local/bin:$PATH
RUN curl -fsSL https://mise.run | MISE_INSTALL_PATH=/usr/local/bin/mise sh

WORKDIR /work
COPY mise.toml ./
RUN mise trust && mise install

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --silent && pnpm exec playwright install --with-deps chromium

RUN useradd --create-home tester && chown -R tester /work /mise /pnpm-store /ms-playwright
USER tester
ENV TEST_BROWSER=chromium
