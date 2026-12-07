# Build from the repository root: docker build -f crates/orbit-server/Dockerfile .
FROM rust:1.99-bookworm AS build
WORKDIR /src
COPY . .
RUN cargo build --release --locked -p orbit-server

# Minimal image, no shell, runs as a non-root user. Secrets come from the environment.
FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=build /src/target/release/orbit-server /usr/local/bin/orbit-server
USER nonroot
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/orbit-server"]
