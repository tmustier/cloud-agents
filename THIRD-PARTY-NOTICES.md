# Third-Party Notices

Original code in `cloud-agents` is licensed under the [MIT License](LICENSE). That licence does not cover the
third-party code, fonts, icons, skills, models, or trademarks listed below, which remain subject to their own terms.

`cloud-agents` is an independent open-source project and is not affiliated with, endorsed by, or sponsored by Cloudflare,
Anthropic, OpenAI, Google, xAI, or any third-party service shown in the connector directory.

---

## 1. Vendored & Adapted Source Code

### pi-roam-voice (MIT)

- **Where:** `web/voice/{barge-in,interruption,playback,policy,protocol,speech-text,speech-session}.ts`, `web/voice/LICENSE`,
  and `container-speech/Dockerfile` (`pi-speech-linux-x64` binary pinned at commit `528bc0ed`)
- **Source:** https://github.com/badlogic/pi-roam-voice
- **Copyright:** Copyright (c) 2026 Mario Zechner — MIT License.

### pi-roam-computer-use (MIT)

- **Where:** `clients/pi-roam/shared/desktop-{zoom,two-fingers,trackpad}.ts`
- **Source:** https://github.com/badlogic/pi-roam-computer-use
- **Copyright:** Copyright (c) 2026 Mario Zechner — MIT License.

### howaboua-agent-stuff (MIT)

- **Where:** `src/voice.ts` (Codex Live WebRTC call setup), `web/voice-call.ts` (duplex voice call & transcript
  handoff), and `src/audio.ts` (native Codex `input_audio` rewriting and WAV bounds)
- **Source:** https://github.com/IgorWarzocha/howaboua-agent-stuff
- **Copyright:** Copyright (c) 2026 Igor Warzocha — MIT License.

### T3 Code (MIT)

- **Where:** `src/antigravity/bridge.mjs`, `src/antigravity/failure.ts` and `src/antigravity/conversation.ts` (how the
  Antigravity CLI records failures, limits and its checklist, which errors leave a session stuck, and the word joiner
  in slash commands; adapted from commit `4ea92bc9`)
- **Source:** https://github.com/pingdotgg/t3code
- **Copyright:** Copyright (c) 2026 T3 Tools Inc. — MIT License.

### Ghostty's terminal, and tailrex's wrapper for it (MIT)

- **Where:** `web/terminal/vt/` (from tailrex commit `c5e3b6a317dbc95aa53b378225c35f35a168320b`, changed) and
  `web/terminal/ghosttyvt.wasm`, built from it and Ghostty commit `a5ed303d0a067e11b839b9d63dc7e4dfe5123faf`
- **Source:** https://github.com/akameco/tailrex and https://github.com/ghostty-org/ghostty
- **Copyright:** Copyright (c) 2024 Mitchell Hashimoto, Ghostty contributors; tailrex as in `web/terminal/vt/LICENSE`

### Waymote (MIT)

- **Where:** `clients/pi-roam/shared/vendor/waymote/` (v0.1.11 browser SDK, modified; licence and modification notes preserved
  in directory) and `container/Dockerfile` (`waymote-server-0.1.11`)
- **Source:** https://github.com/rockorager/waymote
- **Copyright:** Copyright (c) 2026 Tim Culverhouse — MIT License.

### Google Material Symbols (Apache 2.0)

- **Where:** `clients/pi-roam/cloud-coding/cloud-mark.ts` (and transitively via `@earendil-works/elanor-icons-react`)
- **Source:** https://github.com/google/material-design-icons
- **Licence:** Apache License 2.0 (Copyright Google LLC).

### LobeHub Lobe Icons (MIT)

- **Where:** `web/maker-logos.ts`
- **Source:** https://github.com/lobehub/lobe-icons
- **Copyright:** Copyright (c) 2023 LobeHub — MIT License. Underlying provider trademarks remain the property of their
  respective owners (see Section 6 below).

### UsefulSoftwareCo Integrations Directory (MIT)

- **Where:** `src/connector-directory.json`
- **Source:** https://github.com/UsefulSoftwareCo/integrations
- **Copyright:** Copyright (c) 2026 Rhys Sullivan — MIT License.

### Anthropic Document Skills (Apache 2.0)

- **Where:** `container/skills.json`, `src/skills.json` (pinned commit `c82f95bc9d46711013adb11f692bcd915f559ce0`:
  `docx`, `pdf`, `xlsx` skill excerpts and build references)
- **Source:** https://github.com/anthropics/skills
- **Licence:** Apache License 2.0 (Copyright Anthropic, PBC). Metadata summaries in `src/skills.json` are extracted
  from upstream `SKILL.md` frontmatter.

### Additional References

- `unslop` method (MIT License, Matt Shumer): https://github.com/mshumer/unslop — adapted in
  `container/own-skills/unslop/SKILL.md` and `src/skills.json`.
- `vibes` (MIT License, Thomas Mustier): https://github.com/tmustier/vibes — build-time skills in
  `container/skills.json` (`theory-of-mind`, `socratic-tutor`) and `src/feedback.ts` lineage.

---

## 2. Shipped Web Assets & Bundled Libraries

The built web application also serves a plain-text copy of the browser notices at `/THIRD-PARTY-NOTICES.txt`:

- **Pi Runtime, AI & Roam Libraries** (`@earendil-works/pi-*`, `@earendil-works/chord`,
  `@earendil-works/pi-coding-agent`): MIT License (Copyright (c) 2026 Earendil Inc. / Mario Zechner;
  https://github.com/earendil-works/pi). `pi-env` Windows distributions also include Microsoft ConPTY (MIT).
- **Elanor React** (`@earendil-works/elanor-react`, https://github.com/earendil-works/elanor): MIT License
  (Copyright (c) 2026 Earendil Inc.), except `composer/editor/*` derived from `vercel-labs/ui`
  (https://github.com/vercel-labs/ui, Copyright 2026 Vercel, Inc. — Apache License 2.0).
- **Elanor Markdown** (`@earendil-works/elanor-markdown`): MIT License (Copyright (c) 2026 Earendil Inc.).
- **Elanor Design Tokens** (`@earendil-works/design-tokens`): ISC License (Copyright (c) 2026 Earendil Inc.).
- **Elanor Icons** (`@earendil-works/elanor-icons-react`): Apache License 2.0 (wraps Google Material Symbols).
- **Elanor / Niphra Fonts** (`@earendil-works/elanor-fonts`): SIL Open Font License 1.1 (OFL-1.1). Includes modified
  versions of Commit Mono (Copyright 2023 Commit Mono authors / Eigil Nikolajsen), Atkinson Hyperlegible Next
  (Copyright 2020-2024 The Atkinson Hyperlegible Next Project Authors), Noto Arabic (Copyright 2022 The Noto Project
  Authors), EB Garamond (Copyright 2017 The EB Garamond Project Authors), Niphra Serif (Copyright 2025 Steinberg Media
  Technologies GmbH, Daniel Benjamin Miller; Copyright 2026 The Niphra Project Authors), and Departure Mono (Copyright
  2022-2024 Helena Zhang).
- **React & React DOM**: MIT License (Copyright Meta Platforms, Inc. and affiliates).
- **Cloudflare `agents` SDK**: MIT License (https://github.com/cloudflare/agents).
- **PDF.js (`pdfjs-dist`)**: Apache License 2.0 (Mozilla Foundation, https://github.com/mozilla/pdf.js) — shipped as
  static web assets under `assets/pdf-*/`, including `standard_fonts` (Foxit, BSD-3-Clause; Liberation Sans, GPL-2.0
  with Red Hat Font Exception) and `wasm` / fallback decoders (JBIG2, OpenJPEG, QCMS, QuickJS).
- **Mammoth (`mammoth`)**: BSD-2-Clause License (Copyright (c) 2013 Michael Williamson,
  https://github.com/mwilliamson/mammoth.js) — shipped as static web assets under `assets/word-*/` (bundles `jszip`,
  `underscore`, `xmlbuilder`, `@xmldom/xmldom`, `base64-js`, `dingbat-to-unicode`, and `lop`).
- **Prettier (`prettier`)**: MIT License (Copyright © James Long and contributors, https://github.com/prettier/prettier) —
  shipped as static web assets under `assets/prettier-*/`.
- **Highlights (`@pierre/highlights`)**: Apache License 2.0 (https://diffs.com/docs#highlights).
- **Elanor Code Themes** (`@earendil-works/elanor-code-themes`): MIT License (Copyright (c) 2026 Earendil Inc.).
- **SheetJS `ssf`**: Apache License 2.0 (https://github.com/SheetJS/ssf).
- **fflate**: MIT License (Copyright (c) 2023 Arjun Barrett, https://github.com/101arrowz/fflate).
- **Marked (`marked`)**: MIT License (Copyright (c) Christopher Jeffrey, https://github.com/markedjs/marked).
- **MCP TypeScript SDK (`@modelcontextprotocol/client`)**: Apache License 2.0 (Anthropic, PBC,
  https://github.com/modelcontextprotocol/typescript-sdk).
- **libphonenumber-js**: MIT License (Nikolay Kuchumov, https://gitlab.com/catamphetamine/libphonenumber-js; metadata
  derived from Google `libphonenumber`, Apache License 2.0).
- **jose**: MIT License (Filip Skokan, https://github.com/panva/jose).
- **aws4fetch**: MIT License (Michael Hart, https://github.com/mhart/aws4fetch).
- **xterm.js (`@xterm/xterm`, `@xterm/addon-fit`)**: MIT License (`clients/pi-roam/`,
  https://github.com/xtermjs/xterm.js).

---

## 3. Container Recipes & Speech Models

Dockerfiles under `container/`, `container-jobs/`, and `container-speech/` are provided as build recipes only. Do not
redistribute prebuilt container images containing proprietary software (such as Google Chrome) or models with
redistribution terms without complying with their licences:

- **Google Chrome** (`container/Dockerfile`): Proprietary; Google Chrome Terms of Service prohibit redistribution
  without permission. Build images privately or substitute an eligible Chromium build before redistributing.
- **labwc** (`container/Dockerfile`): GPL-2.0 (https://github.com/labwc/labwc).
- **wlroots** (`container/Dockerfile`): MIT License (https://gitlab.freedesktop.org/wlroots/wlroots).
- **Waymote server** (`container/Dockerfile`): MIT License (Copyright (c) 2026 Tim Culverhouse,
  https://github.com/rockorager/waymote).
- **cua-driver** (`container/Dockerfile`): MIT License (Copyright (c) 2025 Cua AI, Inc.,
  https://github.com/trycua/cua).
- **agent-browser** (`container/package.json`, `container/Dockerfile`): Apache License 2.0 (Vercel Labs,
  https://github.com/vercel-labs/agent-browser).
- **Jobs container tools** (`container-jobs/Dockerfile`): `@earendil-works/pi-coding-agent` (MIT), `trafilatura`
  (Apache-2.0), `boto3` (Apache-2.0), and `pillow` (MIT-CMU).
- **Speech server & models** (`container-speech/THIRD-PARTY-NOTICES.md`):
  - `pi-speech` binary (`badlogic/pi-roam-voice`, MIT, Copyright (c) 2026 Mario Zechner) and Supertone text-splitting
    logic (MIT, Copyright (c) 2025 Supertone Inc.).
  - **Supertonic 3** (https://huggingface.co/Supertone/supertonic-3): BigScience Open RAIL-M
    (`container-speech/licenses/supertonic-3-OpenRAIL-M.txt`). Note that Open RAIL-M §5 and Attachment A carry
    use-based restrictions (including disclosing machine-generated audio) that deployers must pass through when
    exposing TTS to other users.
  - **Parakeet TDT 0.6B v3** (NVIDIA Corporation, CC BY 4.0; GGUF conversion by `handy-computer` for
    `transcribe.cpp`, MIT).
  - **Silero VAD 6.3** (Silero Team, MIT, `container-speech/licenses/silero-vad-MIT.txt`).
  - Rust crates listed in `container-speech/licenses/rust-crates.txt`.

---

## 4. Standard Licence Texts (MIT, ISC & BSD-2-Clause)

### MIT License (for MIT-licensed components above)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

### ISC License (`@earendil-works/design-tokens`)

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted,
provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN
AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE
OF THIS SOFTWARE.

### BSD-2-Clause License (`mammoth`)

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following
   disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following
   disclaimer in the documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF
THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

For full texts of Apache License 2.0, SIL Open Font License 1.1, CC BY 4.0, and GPL-2.0, see the respective SPDX
identifiers (`Apache-2.0`, `OFL-1.1`, `CC-BY-4.0`, `GPL-2.0-only`).

---

## 5. Map Data

When no custom `MAP_TILE_*` provider is configured, interactive maps display tiles from OpenStreetMap
(`tile.openstreetmap.org`). Map data is © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
available under the [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/). Heavy or commercial
deployments should configure a dedicated tile provider via `MAP_TILE_LIGHT_URL` / `MAP_TILE_DARK_URL`.

---

## 6. Third-Party Trademarks & Service Icons

Service icons under `web/public/connector-icons/` and provider marks in `web/maker-logos.ts` represent third-party
services supported as connectors or model providers. Those trademarks and logos remain the property of their respective
owners and are **not** licensed under this repository's MIT License. They are included solely to identify compatible
services and will be removed promptly on request.
