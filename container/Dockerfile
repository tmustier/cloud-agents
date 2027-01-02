FROM --platform=linux/amd64 debian:trixie-slim@sha256:110eb7328fd5fe79e6ffe98b9049db1d444f645f6978f5b3575aefdf998d4dea AS compositor
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates g++ gcc git hwdata libcairo2-dev libdisplay-info-dev libdrm-dev libinput-dev libliftoff-dev libpango1.0-dev libpixman-1-dev \
      libseat-dev libudev-dev libwayland-dev libxcb-composite0-dev libxcb-ewmh-dev libxcb-icccm4-dev libxcb-res0-dev \
      libxcb-xfixes0-dev libxkbcommon-dev libxml2-dev meson pkg-config wayland-protocols xwayland
# Debian's wlroots has no ext-data-control, which carries the clipboard, and can crash when a viewer scrolls.
RUN git clone --depth 1 --branch 0.19.3 https://gitlab.freedesktop.org/wlroots/wlroots.git /src/wlroots \
 && test "$(git -C /src/wlroots rev-parse HEAD)" = 88a869855742281c98c22cab9641b317b8d065ef \
 && meson setup /src/wlroots/build /src/wlroots --prefix=/usr --libdir=lib --wrap-mode=nofallback --buildtype=release --default-library=static \
      -Dbackends=drm,libinput -Drenderers= -Dallocators= -Dsession=enabled -Dxwayland=enabled -Dexamples=false \
 && ninja -C /src/wlroots/build install
RUN git clone --depth 1 --branch 0.9.8 https://github.com/labwc/labwc.git /src/labwc \
 && test "$(git -C /src/labwc rev-parse HEAD)" = 42bee04163149e4209517d645435156ca8aff6de \
 && meson setup /src/labwc/build /src/labwc --prefix=/usr --wrap-mode=nofallback --buildtype=release \
      -Dxwayland=enabled -Dsvg=disabled -Dicon=disabled -Dnls=disabled -Dman-pages=disabled \
 && ninja -C /src/labwc/build && strip /src/labwc/build/labwc

FROM --platform=linux/amd64 debian:trixie-slim@sha256:110eb7328fd5fe79e6ffe98b9049db1d444f645f6978f5b3575aefdf998d4dea AS blood
RUN apt-get update \
 && apt-get install -y --no-install-recommends binutils ca-certificates clang curl git lld musl-dev musl-tools \
 && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /opt/blood \
 && curl -fsSL -o /tmp/blood.tar.gz \
      https://github.com/anomalyco/blood/releases/download/v0.0.30/blood-0.0.30-linux-x86_64.tar.gz \
 && echo "634709a5df3dcea0b6922ad6d48c426cfe92987f1457c4a13e678ab4915cf1ab  /tmp/blood.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/blood.tar.gz -C /opt/blood \
 && rm /tmp/blood.tar.gz
COPY blood /src/blood-bins
RUN git clone --depth 1 --branch v0.0.30 https://github.com/anomalyco/blood.git /src/blood-bins/blood-repo \
 && test "$(git -C /src/blood-bins/blood-repo rev-parse HEAD)" = c28f09053cb2fdabfd3bd6ee6aa8222ad3614309 \
 && mkdir -p /out \
 && cd /src/blood-bins \
 && BLOOD_TOOLCHAIN=local BLOOD_CPU=generic /opt/blood/blood build browser_proxy.main --opt 2 -o /out/browser-proxy \
 && strip /out/browser-proxy \
 && BLOOD_TOOLCHAIN=local BLOOD_CPU=generic /opt/blood/blood build cloud_agent_guest.main --opt 2 -o /out/cloud-agent-guest \
 && strip /out/cloud-agent-guest \
 && BLOOD_TOOLCHAIN=local BLOOD_CPU=generic /opt/blood/blood build guest_proxy.main --target x86_64-unknown-linux-musl --opt 2 -o /out/guest-proxy \
 && strip /out/guest-proxy

FROM --platform=linux/amd64 debian:trixie-slim@sha256:110eb7328fd5fe79e6ffe98b9049db1d444f645f6978f5b3575aefdf998d4dea
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bash build-essential ca-certificates curl file git gh jq less libatomic1 procps python3 python3-pip python3-venv ripgrep sudo unzip xz-utils zstd \
 && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/node.tar.xz https://nodejs.org/dist/v26.15.1/node-v26.15.1-linux-x64.tar.xz \
 && echo "382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae  /tmp/node.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components 1 --exclude CHANGELOG.md --exclude LICENSE --exclude README.md \
 && rm /tmp/node.tar.xz
RUN curl -fsSL -o /tmp/go.tar.gz https://go.dev/dl/go1.27.5.linux-amd64.tar.gz \
 && echo "174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91  /tmp/go.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/go.tar.gz -C /usr/local --exclude go/test --exclude go/doc --exclude go/api \
 && rm /tmp/go.tar.gz \
 && ln -s /usr/local/go/bin/go /usr/local/go/bin/gofmt /usr/local/bin/
# What the skills in skills.json run.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      fonts-dejavu-core fonts-liberation libreoffice-calc-nogui libreoffice-impress-nogui libreoffice-writer-nogui \
      pandoc poppler-utils python-is-python3 qpdf tesseract-ocr zip \
 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt /opt/tools/
RUN pip install --no-cache-dir --break-system-packages --ignore-installed --only-binary=:all: --require-hashes -r /opt/tools/requirements.txt
COPY package.json package-lock.json /opt/tools/
RUN npm ci --prefix /opt/tools --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force \
 && cd /opt/tools/node_modules \
 && ln -s /opt/tools/node_modules/agent-browser /opt/tools/node_modules/docx /opt/tools/node_modules/pdf-lib /opt/tools/node_modules/pnpm /usr/local/lib/node_modules/ \
 && ln -s /usr/local/lib/node_modules /node_modules \
 && for cmd in pnpm pn pnpx pnx; do ln -f @pnpm/exe.linux-x64/pnpm pnpm/$cmd && ln -s ../lib/node_modules/pnpm/$cmd /usr/local/bin/$cmd || exit 1; done \
 && ln @agent-browser/cli-linux-x64-gnu/bin/agent-browser agent-browser/bin/agent-browser-linux-x64 \
 && ln -s ../lib/node_modules/agent-browser/bin/agent-browser-linux-x64 /usr/local/bin/agent-browser \
 && cd / && pnpm --version && /usr/local/bin/agent-browser --version \
 && node -e 'require("docx"); require("pdf-lib")'
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      at-spi2-core dbus-daemon foot grim libcairo2 libdisplay-info2 libegl-mesa0 libegl1 libinput10 libliftoff0 libnss3-tools \
      libpangocairo-1.0-0 libpixman-1-0 libseat1 libxcb-composite0 libxcb-ewmh2 libxcb-icccm4 libxcb-res0 libxcb-xfixes0 libxkbcommon0 \
      libxml2 wlr-randr wtype xwayland \
 && rm -rf /var/lib/apt/lists/*
# Cua Driver reports its use and checks for updates unless its config turns both off.
RUN curl -fsSL -o /tmp/cua-driver.tar.gz \
      https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.86.0/cua-driver-rs-0.86.0-linux-x86_64-cli.tar.gz \
 && echo "901f5db705e49314663be4c26540cded38ec748145dc937aaafb05effb2436c4  /tmp/cua-driver.tar.gz" | sha256sum -c - \
 && mkdir -p /opt/cua-driver /root/.cua-driver \
 && tar -xzf /tmp/cua-driver.tar.gz -C /opt/cua-driver cua-driver LICENSE THIRD_PARTY_NOTICES.md \
 && rm /tmp/cua-driver.tar.gz \
 && printf '{"telemetry_enabled":false,"update_check_enabled":false}\n' > /root/.cua-driver/config.json
# Debian's Chromium trails Chrome's security fixes. The version file changes with each release, so a cached layer can't.
COPY chrome-version /tmp/chrome-version
RUN curl -fsSL -o /etc/apt/keyrings/google.asc https://dl.google.com/linux/linux_signing_key.pub \
 && echo 'deb [arch=amd64 signed-by=/etc/apt/keyrings/google.asc,EB4C1BFD4F042F6DDDCCEC917721F63BD38B4796] https://dl.google.com/linux/chrome/deb/ stable main' \
      > /etc/apt/sources.list.d/google-chrome.list \
 && apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends google-chrome-stable \
 && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/waymote.tar.gz \
      https://github.com/rockorager/waymote/releases/download/v0.1.11/waymote-server-0.1.11-linux-x86_64.tar.gz \
 && echo "e41f3c545ad83313a83eda1f6ef236b3134b6e9b444629f488282b24898e964c  /tmp/waymote.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/waymote.tar.gz -C /usr/local --strip-components 1 --wildcards '*/bin/*' \
 && rm /tmp/waymote.tar.gz
COPY --from=compositor /src/labwc/build/labwc /usr/local/bin/labwc
COPY --from=blood /out/browser-proxy /usr/local/sbin/browser-proxy
COPY --from=blood /out/cloud-agent-guest /usr/local/bin/cloud-agent-guest
COPY --from=blood /out/guest-proxy /usr/local/bin/guest-proxy
RUN ln -s /usr/local/bin/cloud-agent-guest /usr/local/bin/workspace-files \
 && ln -s /usr/local/bin/cloud-agent-guest /usr/local/bin/read-image \
 && ln -s /usr/local/bin/cloud-agent-guest /usr/local/bin/desktop-fields \
 && ln -s /usr/local/bin/cloud-agent-guest /usr/local/bin/track-command \
 && ln -s /usr/local/bin/cloud-agent-guest /usr/local/sbin/desktop-ready \
 && ln -s /usr/local/bin/cloud-agent-guest /usr/local/sbin/desktop-chrome \
 && ln -s /usr/local/bin/cloud-agent-guest /usr/local/sbin/desktop-session \
 && ! ldd /usr/local/bin/labwc /usr/local/bin/waymote-streamd /usr/local/sbin/browser-proxy /usr/local/bin/cloud-agent-guest | grep 'not found' \
 && ! ldd /usr/local/bin/guest-proxy 2>/dev/null
COPY desktop/labwc /etc/xdg/labwc
# Without it, a sign-in at Google in a page also signs in Chrome, and its owner's extensions, proxies and logins come along.
COPY desktop/chrome-policy.json /etc/opt/chrome/policies/managed/cloud-agents.json
COPY desktop/desktop desktop/desktop-chrome.py desktop/agent-browser desktop/desktop-session.py desktop/cua-driver desktop/browser-proxy.ts /usr/local/sbin/
COPY skills /opt/skills
COPY pi-env /usr/local/bin/pi-env
COPY kb /usr/local/bin/kb
RUN mkdir -p /workspace && git config --system init.defaultBranch main
WORKDIR /workspace
