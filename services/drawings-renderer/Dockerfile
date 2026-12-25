# syntax=docker/dockerfile:1
# drawings-renderer: Rust (axum + pdfium-render) sidecar. Build context: services.
# CI runs the unit tests with `docker build --target builder -f services/drawings-renderer/Dockerfile services`.

# PDFium build matching the pdfium-render `pdfium_latest` API (8125). Bump both together and
# take the digests from the release assets of https://github.com/bblanchon/pdfium-binaries.
ARG PDFIUM_RELEASE=chromium/8125
ARG PDFIUM_SHA256_AMD64=e1c3ce6e270cb5e0c20816b379ad9f2c1309972697c505f508de92bf5e7d6659
ARG PDFIUM_SHA256_ARM64=8b8818f2ec57d1b213d952ca6d7f0ffeca9d0110487d0e20ad83ba918bc92efa

FROM debian:bookworm-slim AS pdfium
ARG TARGETARCH
ARG PDFIUM_RELEASE
ARG PDFIUM_SHA256_AMD64
ARG PDFIUM_SHA256_ARM64
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    case "${TARGETARCH:-}" in \
      amd64) asset=pdfium-linux-x64.tgz; sum="$PDFIUM_SHA256_AMD64" ;; \
      arm64) asset=pdfium-linux-arm64.tgz; sum="$PDFIUM_SHA256_ARM64" ;; \
      *) echo "TARGETARCH '${TARGETARCH:-}' tidak didukung (amd64/arm64, perlu BuildKit)" >&2; exit 1 ;; \
    esac; \
    curl -fsSL --retry 3 -o /tmp/pdfium.tgz \
      "https://github.com/bblanchon/pdfium-binaries/releases/download/${PDFIUM_RELEASE}/${asset}"; \
    echo "${sum}  /tmp/pdfium.tgz" | sha256sum -c -; \
    mkdir -p /opt/pdfium; \
    tar -xzf /tmp/pdfium.tgz -C /opt/pdfium lib/libpdfium.so; \
    rm /tmp/pdfium.tgz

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
    && cargo build --release --locked -p drawings-renderer \
    && rm -rf crates/plant-common/src drawings-renderer/src
COPY crates/plant-common/src crates/plant-common/src
COPY drawings-renderer/src drawings-renderer/src
COPY --from=pdfium /opt/pdfium/lib/libpdfium.so /opt/pdfium/libpdfium.so
RUN apt-get update \
    && apt-get install -y --no-install-recommends qpdf \
    && rm -rf /var/lib/apt/lists/*
RUN touch crates/plant-common/src/lib.rs drawings-renderer/src/main.rs \
    && PDFIUM_LIB_PATH=/opt/pdfium/libpdfium.so cargo test --release --locked -p plant-common -p drawings-renderer \
    && cargo build --release --locked -p drawings-renderer

# glibc runtime: libpdfium.so from pdfium-binaries is built against glibc (not musl/Alpine).
FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates qpdf \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --user-group --no-create-home --shell /usr/sbin/nologin renderer \
    && install -d -o renderer -g renderer -m 700 /var/cache/drawings-renderer
COPY --from=pdfium /opt/pdfium/lib/libpdfium.so /usr/local/lib/libpdfium.so
COPY --from=builder /src/target/release/drawings-renderer /usr/local/bin/drawings-renderer
RUN ldconfig
USER renderer
ENV PORT=8080 \
    CACHE_DIR=/var/cache/drawings-renderer \
    PDFIUM_LIB_PATH=/usr/local/lib/libpdfium.so \
    QPDF_BIN=/usr/bin/qpdf
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=8s --start-period=10s --retries=3 \
    CMD ["/usr/local/bin/drawings-renderer", "--healthcheck"]
ENTRYPOINT ["/usr/local/bin/drawings-renderer"]
