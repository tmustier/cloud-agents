# Interfaces, Visual Views, Portals & Voice

> **Snapshot notice:** Describes `cloud-agents` as of commit `9948ccd2`.

`cloud-agents` is built to be operated comfortably from a phone between other tasks, while still giving you full terminals, diffs, and local editor workflows when you are at a desk.

## Four ways to talk to agents

| Client | How it connects | Best for |
| --- | --- | --- |
| **Web PWA** (`web/`, `src/web.ts`) | One-time browser/phone pairing (`cloud-agents pair`) for immediate access without a custom domain, or a custom domain behind Cloudflare Access as an optional hardening gate (with strict CSP and SSR boot data). | Mobile triage (Focus), structured questions, visual views, live desktop takeover, a terminal in each sandbox, Portals, and voice. |
| **CLI** (`cli/cloud-agents.ts`) | Bearer token against `workers.dev`. | Scripting, starting tasks from a terminal, SQL queries (`cloud-agents sql`), managing users/tokens/jobs/runners. |
| **Slack** (`src/slack.ts`) | Signed webhooks (`HMAC-SHA256`, 5-minute replay window). | One agent per thread, quick commands (`!ls`, `!approvals`, `!status`, `!stop`, `!steer`), approval buttons, and fallback alerts. |
| **Pi Roam plugin** (`clients/pi-roam/`) | Bearer token + `/sessions/:id/connect` (`src/pi-session/`). | Running **Cloud** sessions inside Pi alongside local machines, with synced session list, Files/Changes/Terminals/Desktop panes, approval cards, and agent-callable fleet tools. |

The Web PWA intentionally exposes a narrower `/api/*` surface (`webRefusal` in `src/web.ts`) than the bearer-token API: a browser session can prompt agents, decide approvals, and configure connections or secrets (write-only), but cannot list/mint API tokens, manage scheduled jobs, open raw admin logs, or add/revoke paired runners.

## Mobile-first PWA workflows

- **Focus (`web/focus.ts`):** A swipeable triage queue ordered by **Needs you** (pending approvals, open questions, run failures, missed schedules) followed by **Ready** (unread results and snoozed returns). Each card pairs the decision or answer with the picture, recording, or live HTML artifact the agent showed with it. What was shown and seen before that stays as a small, dated reminder that opens on a press.
- **Structured questions (`ask_owner`):** Instead of burying choices in prose, agents present tap-to-answer cards with optional recommendations (`pick`), one answer or several (`multiple` with `picks`), per-option preview images/HTML (`shows`), or specialized forms:
  - `secret` — prefilled form where the owner pastes only the secret value (never echoed to the agent).
  - `connect` — one-button OAuth sign-in card that works on any device.
  - `fill` — a card for what a page asks: text, one option of several (`select`) or any number (`multi_select`), and passwords/2FA codes (works with mobile password managers) as ephemeral `once:<field>` values for `type_secret`.
- **Live Plan & Topics:** `plan` displays a live progress checklist while an agent works; `where_it_stands` maintains a collapsible status strip at the top of multi-subject conversations (such as planning a trip with flights, hotels, and dinners in one thread).

<p align="center">
  <img src="../media/mobile-focus.png" alt="Focus triage card" width="230" />
  <img src="../media/mobile-question.png" alt="Structured ask_owner question card" width="230" />
  <img src="../media/mobile-plan.png" alt="Live ticked-off agent plan" width="230" />
</p>

## Visual artifacts & native UI views

Agents render rich views directly inside conversations:

- **Native `ui` views (`src/ui-views.ts`):** Stored in R2 as `application/vnd.cloud-agents.<kind>+json` and updated in place by stable `id`:
  - `map` — interactive slippy map + swipeable photo cards or day-by-day itineraries, with proxied map tiles (customizable via `MAP_TILE_*`), automatic R2 photo mirroring, optional Google Places enrichment via `Egress`, and pick-to-composer chips.
  - `desktop` — live snapshot of the sandbox screen that expands into an interactive Waymote desktop stream so the owner can watch or take over directly (e.g., to pass a visual sign-in check).
  - `file` — readable workspace file viewer or git diff right in the thread.
- **Files, live HTML & comparisons (`send_file`):** Images, audio/video recordings, side-by-side **before/after** screenshot or video comparisons (`before` parameter), and self-contained single-file HTML pages rendered inside opaque-origin sandboxed iframes (no network or storage access) that can populate the composer via `pi.answer(...)` after user interaction.

<p align="center">
  <img src="../media/mobile-map.png" alt="Interactive dark-mode map view inside a chat" width="240" />
  <img src="../media/mobile-handback.png" alt="Structured hand-back proof strip with Chose for you and Left open" width="240" />
</p>

## Portals (live sandbox web previews)

When an agent builds a web app inside a Cloudflare sandbox, the `portal` tool publishes it at `https://<agent>-<port>.<PORTAL_DOMAIN>`:

1. **Separate root domain:** `PORTAL_DOMAIN` must be a different registered domain from `CLOUD_AGENTS_DOMAIN` so untrusted app JavaScript cannot share cookies with the control plane.
2. **Worker-managed sign-in:** Leave Cloudflare Access off the portal domain. Opening a portal redirects to `signin.<PORTAL_DOMAIN>`, which trades a 60-second HS256 ticket for a 24-hour `HttpOnly; Secure; SameSite=None; Partitioned` cookie scoped strictly to that `<agent>-<port>` host.
3. **Header & redirect hygiene:** `src/portals.ts` strips Cloudflare/client identity headers and service bearer tokens before forwarding to the sandbox, rewrites `localhost:<port>` redirects back to the portal origin, sets `frame-ancestors 'self' https://<CLOUD_AGENTS_DOMAIN>` so the app can render beside the chat, and automatically restarts the registered server command if the sandbox slept.

![Live Portal web preview running beside a chat in dark mode](../media/guide-portal.png)

## Three voice modes & multi-topic routing

```mermaid
flowchart LR
  Mic["Browser Microphone<br/>(Web PWA)"]

  subgraph Modes["Three Voice Modes"]
    Dict["1. Dictation / Native Audio<br/>Tap Mic → Finish"]
    Live["2. Live Voice (Speech DO)<br/>Tap Phone in Chat<br/>(Any Model)"]
    Codex["3. Codex Live (WebRTC)<br/>Hold Phone / New Agent"]
  end

  subgraph Processing["Speech & Routing"]
    Whisper["Workers AI Whisper<br/>Live phrase STT → Composer"]
    Wav["WAV Attachment (<= 25 MB)<br/>Native audio to GPT-6.3 Astra"]
    SpeechCont["Speech Container (pi-speech)<br/>Silero VAD + Parakeet STT<br/>+ Supertonic 3 TTS (CPU)"]
    Realtime["OpenAI Codex Realtime<br/>WebRTC + Client Delegation"]
    Sorter["Choose-for-me Sorter (src/say.ts)<br/>Split & Route Multi-Topic Input"]
  end

  Agent["Agent DO(s)"]

  Mic --> Dict
  Mic --> Live
  Mic --> Codex

  Dict -->|"other models"| Whisper --> Agent
  Dict -->|"GPT-6.3 Astra"| Wav --> Agent
  Live -->|"WebSocket room"| SpeechCont <-->|"barge-in & streaming TTS"| Agent
  Codex -->|"SDP via /voice/call"| Realtime <-->|"delegated prompts"| Agent
  Dict -.->|"Choose for me project"| Sorter --> Agent
```

1. **Dictation & Native Audio (`src/voice.ts`):** Tap the microphone, speak, and tap **Finish**.
   - On **GPT-6.3 Astra**, the recording attaches as a WAV file (up to 25 MB / ~8.5 minutes) so the model hears the audio directly (and can inspect sandbox audio files with `read_audio`).
   - On other models, short phrases stream to **Whisper on Cloudflare Workers AI** for a live transcript preview in the composer.
2. **Live Voice via the `Speech` container (`src/speech.ts`):** Tap the phone button inside any chat for a real-time hands-free conversation with **any model**. A WebSocket room connects to `pi-speech` running on a CPU `standard-2` container (Silero VAD + Parakeet STT + Supertonic 3 TTS, no internet access, 15-minute idle sleep) with barge-in, sentence-by-sentence streaming speech, and voice/language/speed/pause controls under **Settings → Voice**. Saying "stop" cancels both speech and the active agent run.
3. **Codex Live WebRTC (`src/voice.ts`):** Press and hold the phone button in a chat (or tap it on **New thread**) to open a two-way WebRTC call backed by your OpenAI Codex sign-in, which delegates work to the connected cloud agent and relays updates back aloud.
4. **Multi-topic "Choose for me" routing (`src/say.ts`):** When creating a message under **Choose for me** (or pulling the **+** button aside to speak while viewing all projects), you can rattle off several unrelated tasks or status questions in one go. A sorter splits your message in your own words, routes each piece to the matching open thread (or starts a new one), and answers status questions inline. A **Just sent** strip lets you press **Change** to move a piece to another thread, start a fresh thread, or take it back.

<p align="center">
  <img src="../media/mobile-new-agent.png" alt="New thread with Choose for me, model/sandbox pickers, and voice controls" width="260" />
</p>
