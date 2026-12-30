# Third-Party Notices

Original code in `cloud-agents` is licensed under the [MIT License](LICENSE). That licence does not cover the
third-party code, fonts, icons, skills, models, or trademarks listed below, which remain subject to their own terms.

`cloud-agents` is an independent open-source project and is not affiliated with, endorsed by, or sponsored by Cloudflare,
Anthropic, OpenAI, Google, xAI, or any third-party service shown in the connector directory.

---

## 1. Vendored & Adapted Source Code

### pi-roam-voice (MIT)

- **Where:** `web/voice/{speech-text,protocol,policy,playback,interruption,barge-in}.ts`
- **Source:** https://github.com/badlogic/pi-roam-voice
- **Copyright:** Copyright (c) 2026 Mario Zechner — MIT License.

### pi-roam-computer-use (MIT)

- **Where:** `clients/pi-roam/desktop-{zoom,two-fingers,trackpad}.ts`
- **Source:** https://github.com/badlogic/pi-roam-computer-use
- **Copyright:** Copyright (c) 2026 Mario Zechner — MIT License.

### Waymote (MIT)

- **Where:** `clients/pi-roam/vendor/waymote/` (licence and modification notes preserved in directory).

### Google Material Symbols (Apache 2.0)

- **Where:** `clients/pi-roam/cloud-mark.ts`
- **Source:** https://github.com/google/material-design-icons
- **Licence:** Apache License 2.0 (Copyright Google LLC).

### LobeHub Lobe Icons (MIT)

- **Where:** `web/maker-logos.ts`
- **Source:** https://github.com/lobehub/lobe-icons
- **Copyright:** Copyright (c) 2023 LobeHub — MIT License. Underlying provider trademarks remain the property of their
  respective owners (see Section 5 below).

### UsefulSoftwareCo Integrations Directory (MIT)

- **Where:** `src/connector-directory.json`
- **Source:** https://github.com/UsefulSoftwareCo/integrations
- **Copyright:** Copyright (c) 2026 Rhys Sullivan — MIT License.

### Anthropic Document Skills (Apache 2.0)

- **Where:** `container/skills.json`, `src/skills.json` (pinned commit `c82f95bc9d46711013adb11f692bcd915f559ce0`:
  `docx`, `pdf`, `xlsx` skill excerpts and build references)
- **Source:** https://github.com/anthropics/skills
- **Licence:** Apache License 2.0. Metadata summaries in `src/skills.json` are extracted from upstream `SKILL.md`
  frontmatter.

### Additional References

- `howaboua-agent-stuff` (MIT License, Igor Warzocha): https://github.com/IgorWarzocha/howaboua-agent-stuff
- `unslop` method (MIT License, Matt Shumer): https://github.com/mshumer/unslop
- `vibes` (MIT License, Thomas Mustier): https://github.com/tmustier/vibes

---

## 2. Shipped Web Assets & Bundled Libraries

The built web application also serves a plain-text copy of these notices at `/THIRD-PARTY-NOTICES.txt`:

- **Niphra Sans / Arabic / Mono fonts** (`@earendil-works/elanor-fonts`): SIL Open Font License 1.1 (OFL-1.1).
- **Elanor Icons** (`@earendil-works/elanor-icons-react`): Apache License 2.0.
- **Elanor React & Design Tokens** (`@earendil-works/elanor-react`, `@earendil-works/design-tokens`): MIT / ISC.
- **Pi Runtime & AI Libraries** (`@earendil-works/pi-*`): MIT License (Copyright (c) 2026 Earendil Inc.).
- **React & React DOM**: MIT License (Copyright Meta Platforms, Inc. and affiliates).
- **Cloudflare `agents` SDK**: MIT License.

---

## 3. Container Recipes & Speech Models

Dockerfiles under `container/`, `container-jobs/`, and `container-speech/` are provided as build recipes only. Do not
redistribute prebuilt container images containing proprietary software (such as Google Chrome) or models with
redistribution terms without complying with their licences:

- **Google Chrome** (`container/Dockerfile`): Proprietary; Google Chrome Terms of Service prohibit redistribution
  without permission. Build images privately or substitute an eligible Chromium build before redistributing.
- **labwc** (`container/Dockerfile`): GPL-2.0.
- **Speech models** (`container-speech/THIRD-PARTY-NOTICES.md`): Supertonic 3 (BigScience Open RAIL-M), Parakeet TDT
  0.6B v3 (CC BY 4.0, GGUF conversion by handy-computer), Silero VAD 6.3 (MIT), and Rust crates listed in
  `container-speech/licenses/rust-crates.txt`.

---

## 4. MIT License Text (for MIT-licensed components above)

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
