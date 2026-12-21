FROM --platform=linux/amd64 debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bash ca-certificates curl git gh jq less nodejs npm procps python3 python3-pip python3-venv ripgrep unzip zstd \
 && rm -rf /var/lib/apt/lists/*
COPY pi-env /usr/local/bin/pi-env
COPY kb /usr/local/bin/kb
RUN mkdir -p /workspace && git config --system init.defaultBranch main
WORKDIR /workspace
