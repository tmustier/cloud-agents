FROM --platform=linux/amd64 debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends bash ca-certificates curl git jq procps python3 python3-pip zstd \
 && rm -rf /var/lib/apt/lists/* \
 && pip install --no-cache-dir --break-system-packages 'boto3>=1.36,<2'
COPY run-job pack-kb /usr/local/bin/
WORKDIR /root
