# syntax=docker/dockerfile:1
# plant-worker: Rust (axum + rust_xlsxwriter + calamine) worker. Build context: services.
# CI runs the unit tests with `docker build --target builder -f services/plant-worker/Dockerfile services`.

FROM rust:1.86-bookworm AS builder
WORKDIR /src
# Workspace dependencies first so source edits reuse the compiled crate cache.
COPY Cargo.toml Cargo.lock ./
COPY crates/plant-common/Cargo.toml crates/plant-common/Cargo.toml
COPY drawings-renderer/Cargo.toml drawings-renderer/Cargo.toml
COPY plant-worker/Cargo.toml plant-worker/Cargo.toml
RUN mkdir -p crates/plant-common/src drawings-renderer/src plant-worker/src \
    && echo '' > crates/plant-common/src/lib.rs \
    && echo 'fn main() {}' > drawings-renderer/src/main.rs \
    && echo 'fn main() {}' > plant-worker/src/main.rs \
    && cargo build --release --locked -p plant-worker \
    && rm -rf crates/plant-common/src plant-worker/src
COPY crates/plant-common/src crates/plant-common/src
COPY plant-worker/src plant-worker/src
RUN touch crates/plant-common/src/lib.rs plant-worker/src/main.rs \
    && cargo test --release --locked -p plant-common -p plant-worker \
    && cargo build --release --locked -p plant-worker

FROM debian:bookworm-slim AS runtime
RUN useradd --system --uid 10001 --user-group --no-create-home --shell /usr/sbin/nologin worker
COPY --from=builder /src/target/release/plant-worker /usr/local/bin/plant-worker
USER worker
ENV PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=8s --start-period=10s --retries=3 \
    CMD ["/usr/local/bin/plant-worker", "--healthcheck"]
ENTRYPOINT ["/usr/local/bin/plant-worker"]
