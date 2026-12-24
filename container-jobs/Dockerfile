FROM --platform=linux/amd64 node:24-trixie-slim AS node

FROM --platform=linux/amd64 debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends bash ca-certificates curl ffmpeg file git jq procps python3 python3-pip ripgrep zstd \
 && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
# The knowledge base jobs import these, and call Pi for their model work.
RUN pip install --no-cache-dir --break-system-packages 'boto3>=1.36,<2' pillow==12.0.0 trafilatura==2.4.0 uv \
 && ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && npm install --global --no-audit --no-fund @earendil-works/pi-coding-agent@1.11.0 \
 && npm cache clean --force \
 && pi --version
COPY run-job pack-kb sync-repo /usr/local/bin/
WORKDIR /root
