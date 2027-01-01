# Sandbox Native Binaries (Blood `v0.0.30`)

Built automatically in `container/Dockerfile` (`blood-builder` stage) and installed into the sandbox image:

- `/usr/local/sbin/browser-proxy` — native `epoll` HTTP CONNECT + WebSocket credit-flow tunnel proxy (replaces Node `browser-proxy.ts` when present; ~2 MiB RSS vs ~87 MiB).
- `/usr/local/bin/cloud-agent-guest` (symlinked as `/usr/local/bin/workspace-files` and `/usr/local/bin/read-image`) — multi-call Linux helper for parallel SHA-256 + deflate workspace backups and Lanczos image preparation.

All callers fall back automatically to `node /usr/local/sbin/browser-proxy.ts` and `python3` on environments without these binaries (E2B, Sailbox, paired runners, older containers).
