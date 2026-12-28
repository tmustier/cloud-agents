FROM --platform=linux/amd64 node:24-trixie-slim@sha256:b44e0a7ec392495ac86efbc9de372f1924e45c4921257ff8692af039930cd2bb AS node

FROM --platform=linux/amd64 debian:trixie-slim@sha256:110eb7328fd5fe79e6ffe98b9049db1d444f645f6978f5b3575aefdf998d4dea
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends bash ca-certificates curl ffmpeg file git jq procps python3 python3-pip ripgrep squashfs-tools zstd \
 && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
COPY requirements.txt /opt/tools/
RUN pip install --no-cache-dir --break-system-packages --ignore-installed --only-binary=:all: --require-hashes -r /opt/tools/requirements.txt
COPY package.json package-lock.json /opt/tools/
RUN npm ci --prefix /opt/tools --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force \
 && mkdir -p /usr/local/lib/node_modules/@earendil-works \
 && ln -s /opt/tools/node_modules/@earendil-works/pi-coding-agent /usr/local/lib/node_modules/@earendil-works/ \
 && ln -s ../lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js /usr/local/bin/pi \
 && pi --version
COPY run-job pack-kb sync-repo /usr/local/bin/
WORKDIR /root
