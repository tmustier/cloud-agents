FROM --platform=linux/amd64 debian:trixie-slim@sha256:110eb7328fd5fe79e6ffe98b9049db1d444f645f6978f5b3575aefdf998d4dea

RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL --retry 3 -o /usr/local/bin/pi-speech \
      https://raw.githubusercontent.com/badlogic/pi-roam-voice/528bc0edfc2f59181224c3976e2149689a624104/bin/pi-speech-linux-x64 \
 && echo "8f564fcf2f401bce6719d6d41fbcc6d463c518d79bfba6803264ad5d2e57cbfd  /usr/local/bin/pi-speech" | sha256sum -c - \
 && chmod +x /usr/local/bin/pi-speech

COPY models.txt /tmp/models.txt
RUN set -eu; \
    mkdir -p /opt/pi-speech/models; \
    cd /opt/pi-speech/models; \
    while read -r sha path url; do \
      [ -n "$sha" ] || continue; \
      mkdir -p "$(dirname "$path")"; \
      curl -fsSL --retry 3 -o "$path" "$url"; \
      printf '%s  %s\n' "$sha" "$path" | sha256sum -c -; \
    done < /tmp/models.txt; \
    rm -f /tmp/models.txt

COPY THIRD-PARTY-NOTICES.md /opt/pi-speech/THIRD-PARTY-NOTICES.md
COPY licenses /opt/pi-speech/licenses

EXPOSE 8000
ENTRYPOINT ["/usr/local/bin/pi-speech", "serve", "--data", "/opt/pi-speech/models"]
