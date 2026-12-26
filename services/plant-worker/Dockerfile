# syntax=docker/dockerfile:1
# plant-worker: Rust (axum + rust_xlsxwriter + calamine + Typst CLI) worker. Build context: services.
# CI runs the unit tests with `docker build --target builder -f services/plant-worker/Dockerfile services`.

ARG TYPST_VERSION=v0.15.1
ARG TYPST_SHA256_AMD64=a6d077d0a95eed5a2eba715b2dae06be954f624ccbf85758a03f389ded33118c
ARG TYPST_SHA256_ARM64=5aa8d74a3d906e60ea12a66ac2f37f8eef1b14cbad7182a745e393a10c23dcee

FROM debian:bookworm-slim AS typst
ARG TARGETARCH
ARG TYPST_VERSION
ARG TYPST_SHA256_AMD64
ARG TYPST_SHA256_ARM64
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
    && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "${TARGETARCH:-}" in \
      amd64) arch="x86_64"; sum="$TYPST_SHA256_AMD64" ;; \
      arm64) arch="aarch64"; sum="$TYPST_SHA256_ARM64" ;; \
      *) echo "TARGETARCH '${TARGETARCH:-}' tidak didukung (amd64/arm64, perlu BuildKit)" >&2; exit 1 ;; \
    esac; \
    tarball="typst-${arch}-unknown-linux-musl.tar.xz"; \
    curl -fsSL --retry 3 -o /tmp/typst.tar.xz \
      "https://github.com/typst/typst/releases/download/${TYPST_VERSION}/${tarball}"; \
    echo "${sum}  /tmp/typst.tar.xz" | sha256sum -c -; \
    mkdir -p /opt/typst /tmp/typst-extract; \
    tar -xJf /tmp/typst.tar.xz -C /tmp/typst-extract; \
    cp "/tmp/typst-extract/typst-${arch}-unknown-linux-musl/typst" /opt/typst/typst; \
    chmod 0755 /opt/typst/typst; \
    rm -rf /tmp/typst.tar.xz /tmp/typst-extract

FROM rust:1.100.1-bookworm AS builder
WORKDIR /src
# Workspace dependencies first so source edits reuse the compiled crate cache.
COPY Cargo.toml Cargo.lock ./
COPY crates/plant-common/Cargo.toml crates/plant-common/Cargo.toml
COPY crates/plant-auth/Cargo.toml crates/plant-auth/Cargo.toml
COPY crates/plant-bag/Cargo.toml crates/plant-bag/Cargo.toml
COPY crates/plant-cas/Cargo.toml crates/plant-cas/Cargo.toml
COPY crates/plant-consumables/Cargo.toml crates/plant-consumables/Cargo.toml
COPY crates/plant-drawings/Cargo.toml crates/plant-drawings/Cargo.toml
COPY drawings-renderer/Cargo.toml drawings-renderer/Cargo.toml
COPY plant-worker/Cargo.toml plant-worker/Cargo.toml
RUN mkdir -p crates/plant-common/src crates/plant-auth/src crates/plant-bag/src \
      crates/plant-cas/src crates/plant-consumables/src crates/plant-drawings/src \
      drawings-renderer/src plant-worker/src \
    && echo '' > crates/plant-common/src/lib.rs \
    && echo '' > crates/plant-auth/src/lib.rs \
    && echo '' > crates/plant-bag/src/lib.rs \
    && echo '' > crates/plant-cas/src/lib.rs \
    && echo '' > crates/plant-consumables/src/lib.rs \
    && echo '' > crates/plant-drawings/src/lib.rs \
    && echo 'fn main() {}' > drawings-renderer/src/main.rs \
    && echo 'fn main() {}' > plant-worker/src/main.rs \
    && cargo build --release --locked -p plant-worker \
    && rm -rf crates/plant-common/src crates/plant-auth/src crates/plant-bag/src \
      crates/plant-cas/src crates/plant-consumables/src crates/plant-drawings/src plant-worker/src
RUN apt-get update \
    && apt-get install -y --no-install-recommends fonts-dejavu-core util-linux \
    && rm -rf /var/lib/apt/lists/*
COPY --from=typst /opt/typst/typst /usr/local/bin/typst
COPY migrations migrations
COPY crates/plant-common/src crates/plant-common/src
COPY crates/plant-auth/src crates/plant-auth/src
COPY crates/plant-bag/src crates/plant-bag/src
COPY crates/plant-cas/src crates/plant-cas/src
COPY crates/plant-consumables/src crates/plant-consumables/src
COPY crates/plant-drawings/src crates/plant-drawings/src
COPY plant-worker/templates plant-worker/templates
COPY plant-worker/src plant-worker/src
COPY plant-worker/tests/spreadsheet_worker.rs plant-worker/tests/spreadsheet_worker.rs
COPY plant-worker/tests/fixtures/legacy-inspection.xls plant-worker/tests/fixtures/legacy-inspection.xls
RUN touch crates/plant-common/src/lib.rs crates/plant-auth/src/lib.rs crates/plant-bag/src/lib.rs \
      crates/plant-cas/src/lib.rs crates/plant-consumables/src/lib.rs crates/plant-drawings/src/lib.rs \
      plant-worker/src/main.rs \
    && REQUIRE_TYPST_TEST=1 cargo test --release --locked \
      -p plant-common -p plant-auth -p plant-bag -p plant-cas \
      -p plant-consumables -p plant-drawings -p plant-worker \
    && cargo build --release --locked -p plant-worker

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates fonts-dejavu-core util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 worker \
    && useradd --system --uid 1000 --gid 1000 --no-create-home --shell /usr/sbin/nologin worker \
    && install -d -o worker -g worker -m 755 /data/drawings
COPY --from=typst /opt/typst/typst /usr/local/bin/typst
COPY --from=builder /src/target/release/plant-worker /usr/local/bin/plant-worker
USER worker
ENV PORT=8080 \
    TYPST_BIN=/usr/local/bin/typst
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=8s --start-period=10s --retries=3 \
    CMD ["/usr/local/bin/plant-worker", "--healthcheck"]
ENTRYPOINT ["/usr/local/bin/plant-worker"]
