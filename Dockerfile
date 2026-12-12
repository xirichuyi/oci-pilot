# syntax=docker/dockerfile:1
# OCI Pilot — single-container image: Rust API server + built React console.
#   docker compose up -d     (see docker-compose.yml)

# ---------- 1. frontend ----------
FROM node:22-bookworm-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---------- 2. backend ----------
FROM rust:1-bookworm AS server
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
# Build dependencies first so source edits don't recompile them.
RUN mkdir src && echo 'fn main() {}' > src/main.rs \
    && cargo build --release --locked \
    && rm -rf src
COPY src ./src
# Commit shown in「版本与更新」; declared late so it doesn't invalidate the dependency layer.
ARG OCI_PILOT_BUILD=""
ENV OCI_PILOT_BUILD=${OCI_PILOT_BUILD}
RUN touch src/main.rs && cargo build --release --locked

# ---------- 3. runtime ----------
FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl tzdata \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=server /src/target/release/oci-pilot /usr/local/bin/oci-pilot
COPY --from=web /src/web/dist ./web/dist

# All state (config, master key, jobs, daily backups) lives in /app/data — mount it.
ENV OCI_PILOT_DATA=/app/data \
    OCI_PILOT_DEPLOY=docker \
    OCI_PILOT_EDITION=lite \
    TZ=Asia/Shanghai \
    RUST_LOG=oci_pilot=info
VOLUME ["/app/data"]
EXPOSE 8088
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8088/api/auth/status >/dev/null || exit 1
CMD ["oci-pilot", "serve", "--host", "0.0.0.0", "--port", "8088"]
