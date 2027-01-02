# Sandbox Native Binaries (Blood `v0.0.30`)

Built automatically in `container/Dockerfile` (`blood` stage) and installed into the sandbox image:

- `/usr/local/sbin/browser-proxy` — native `epoll` HTTP CONNECT + WebSocket credit-flow tunnel proxy (replaces Node `browser-proxy.ts` when present; ~2 MiB RSS vs ~87 MiB).
- `/usr/local/bin/cloud-agent-guest` — multi-call Linux helper symlinked as:
  - `/usr/local/bin/workspace-files` — parallel SHA-256 + deflate workspace backups
  - `/usr/local/bin/read-image` — Lanczos image preparation
  - `/usr/local/bin/desktop-fields` — CDP form-field geometry watcher (replaces `src/desktop-fields.mjs`)
  - `/usr/local/bin/track-command` — background command runner and tail publisher (replaces inline Python in `src/sandbox.ts`)
  - `/usr/local/sbin/desktop-ready` — warm desktop fast-path check (short-circuits `container/desktop/desktop`)
  - `/usr/local/sbin/desktop-chrome` — Chrome profile status/ready/close helper (replaces `container/desktop/desktop-chrome.py`)
  - `/usr/local/sbin/desktop-session` — per-session `agent-browser` tab binder and reaper (replaces `container/desktop/desktop-session.py`)
- `/usr/local/bin/guest-proxy` — static-musl (`--target x86_64-unknown-linux-musl`) HTTP/TLS 1.3 + WebSocket + `KeptOutput` tunnel proxy with `pkg/verify` formal proofs (`kept_output_verify_tests.blood`), replacing `src/guest-proxy.py` when present.

All callers fall back automatically to Node / Python on environments without these binaries (E2B, Sailbox, paired runners, older containers).
