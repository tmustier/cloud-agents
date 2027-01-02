# Agents, Fleets & Sandboxes

> **Snapshot notice:** Describes `cloud-agents` as of commit `9948ccd2`.

An agent's **brain** (transcript, tool state, signals, schedules) lives inside a Durable Object that never loses state on restart. Its **hands** (shell, files, browser, desktop) live in an interchangeable execution machine that can sleep, resize, or move to another provider without breaking the conversation.

## The durable agent loop

Each `Agent` Durable Object runs `PiHarness` (`@earendil-works/pi-durable`):

- **Unified message delivery:** Every inbound input arrives as a typed envelope (`source`: `user`, `agent`, `child_result`, `schedule`, `webhook`, etc.) with `owner`, `author`, and `requester` provenance persisted before the model runs.
- **Signals & durable waits:** Long waits do not hold a container or CPU open. Gated tool calls park on an `Approval` signal (up to 24 hours); `agent_start(wait: true)` parks on a `ChildResult` signal. The DO hibernates until signaled.
- **External watches:** Agents can subscribe and end their turn instead of polling:
  - `github_watch` — wakes on PR/commit check failures, completion, reviews, comments, or merge.
  - `worker_watch` — wakes when a Cloudflare Worker with Issues enabled throws an exception or 5xx.
  - `runner_watch` — wakes once when a paired local runner comes online.
- **Agent schedules:** `schedule` creates one-shot or recurring jobs inside an agent. An optional bash `script` runs in the sandbox first; if it exits 0 with no output, no model turn is billed. Output or a non-zero exit wakes the agent.
- **Sync:** `AgentSyncCapability` coalesces fleet-list updates into `Control` and retries parent/Slack reply deliveries durably.

## Multi-agent fleets

Any agent can spawn and coordinate other agents while keeping clear parent/child ownership:

- `agent_start` spawns a child idempotently by `(owner, requestId)`. By default it returns immediately and wakes the parent when the child finishes; `wait: true` parks the parent inline until the child settles.
- `agent_send` messages an existing agent (`steer: true` interrupts after the current tool round; `steer: false` queues behind the active run).
- `agents_list` reads the fleet from `Control` without waking idle `Agent` DOs: how much is left of each plan, the agent's own family in full, and what works, needs its owner or will be woken, in a line each. It counts the finished ones, which `finished: true` lists; `id` shows one agent with those below it, and `search` finds agents by name, task or model.
- `agents_list`, `agent_transcript` and `sessions_sql` fit each answer in what the model's harness keeps whole (`src/answer-room.ts`): 9,000 bytes on Antigravity, whose CLI cuts the middle out of any tool result over 10,240 bytes, and 48,000 elsewhere, under Pi's 50 KB. What doesn't fit is left out whole, by agents, lines or rows, with how to ask for the rest. On Antigravity `tool_search` loads only as many tools as its answer can show the arguments of.
- `send_file` and `read_file_ref` pass artifacts across agents via R2 without stuffing binary payloads into transcripts.
- **Policy narrowing:** A child agent inherits its parent's `allowedDomains` by default and can narrow them further, never widen them.

## Sandbox lifecycle

`Sandbox` (`src/sandbox.ts`) manages the machine behind `pi-env serve`, handling locking, backups, adaptive sizing, and sleep so the agent only sees normal file and shell tools.

```mermaid
flowchart LR
  Stopped["Stopped / Hibernated<br/>R2 tar+zstd Backup<br/>Optional Snapshot / Paused VM"]
  Start{"Start / Resume<br/>Serialized Lock"}
  Resume["Fast Resume<br/>E2B/Sailbox Memory Wake<br/>or CF Container Snapshot"]
  ProjectImage["Project image<br/>Shared workspace after .agents/setup<br/>+ the agent's own layer"]
  Cold["Cold Boot<br/>Image Start + R2 Restore<br/>+ .agents/resume"]
  Running["Running<br/>pi-env stdio, Egress Bound,<br/>Periodic 10m R2 Backups"]
  IdleCheck{"Idle Alarm<br/>1m quiet · 5m bg proc<br/>20m owner · 2h busy CPU"}
  Save["Checkpoint<br/>Save Chrome Profile + R2 Backup<br/>+ Snapshot / Pause"]

  Stopped -->|"tool call / terminal / desktop"| Start
  Start -->|"paused VM or matching snapshot"| Resume
  Start -->|"repo agent, new or returning"| ProjectImage
  Start -->|"first boot or image changed"| Cold
  Resume --> Running
  ProjectImage --> Running
  Cold --> Running
  Running --> IdleCheck
  IdleCheck -->|"still active"| Running
  IdleCheck -->|"idle deadline reached"| Save
  Save --> Stopped
```

![Live Chrome desktop streamed inside a chat in dark mode](../media/guide-desktop.png)

### Persistence, backups & project images

- **Portable R2 backups:** While an agent works, `Sandbox` packs `/workspace` every 10 minutes (and before shutdown) into rotating `tar+zstd` archives in R2. Rebuildable caches (`__pycache__`, `.turbo`, `.pytest_cache`, and locked `node_modules` in repos with `.agents/setup`) are excluded, as are folders over 1 GB marked with `CACHEDIR.TAG`, such as a large Rust `target/`, unless Git tracks something in them or they are Python environments. File times are kept to the nanosecond, so Cargo does not rebuild after a restore. Large files are split into separate packs, and if files change mid-pack the previous clean archive is preserved alongside the newer one.
- **Image snapshots:** On Cloudflare, a container snapshot provides a fast resume path when the image digest still matches; if the image was updated or the snapshot expired, startup falls back transparently to R2.
- **Project images:** After a repository was prepared from scratch and that took 5 seconds or more, its workspace is kept as one squashfs file in R2 (`src/project-image.ts`, `src/project-images.ts`). The next agents there, on machines of the same provider, mount it read-only with an overlay on top, fetch the latest commit, and run `.agents/setup` again only when something in `.agents/setup-inputs` changed; a repository without that list runs it for each new commit. Their backups hold only the overlay's upper folder, so they come back as fast as they start. The agent whose workspace becomes an image goes on at once: what it writes from then on lands in a layer of its own. Images are replaced after 72 hours, after a change to a secret that setup could have used (not a card or text for web forms), or after `cloud-agents setups rm`, and deleted once no agent's backup is on one. A setup that writes files outside the workspace still runs on every machine. `PROJECT_IMAGES=off` switches them off.
- **Saved Chrome profiles:** Created under **Settings → Chrome profiles**, encrypted with `PROFILE_KEY` (HKDF-SHA256 + 1 MiB chunked AES-256-GCM) in R2, saved every 2 minutes while active and gracefully flushed on Chrome shutdown. Available on Cloudflare sandboxes only.
- **Knowledge base squashfs:** An optional `kb-store.sqfs` image in `cloud-agents-kb` is fetched lazily on the first `kb` command and mounted read-only (loop mount on Cloudflare; `squashfuse` on E2B and Sailbox).

### Adaptive sizing

Cloudflare sandboxes scale automatically from 2 to 16 GiB RAM and 9 to 30 GB disk (`src/sandbox-size.ts`). **2 / 3 / 4 / 6 GiB** have 4 vCPU, for light work. **8 GiB** with 4 vCPU and **16 GiB** with 8 vCPU are for real builds, such as Rust:

- Usage samples at each backup track peak anonymous memory, disk usage, and OOM kills.
- Crossing a memory/disk threshold or hitting an OOM kill records the larger requirement for both the agent and its repository cohort for 7 days, so the next start allocates the larger tier.
- After quieter runs (3 consecutive quieter runs for an agent, or 24 for a project cohort), memory steps back down one tier to avoid paying for idle headroom.
- What one agent needed raises its repository's other agents to at most 6 GiB, or 8 GiB for a day after repeated OOM kills. An agent keeps 8 or 16 GiB for a day after it last needed them (agent defaults, not requested).
- When commands keep every CPU busy for 10 minutes of one run, in spells of a minute or more, the agent's next start has more CPUs: 8 instead of 4 (agent default, not requested). On Sailbox 2 minutes are enough, from 2 to 4 to 8.
- A picked size wins over all of this: for a project in **Settings → Projects** or `cloud-agents projects set <name> --sandbox-size 16gb`, for one agent with `sandboxSize` in `agent_start`, `cloud-agents start --sandbox-size 8gb` or, by the agent itself, `size` in `sandbox_stop`. `auto` for an agent also overrides its project's.
- Sailbox has the same sizes, with 2 vCPUs up to 6 GiB, and grows while it runs, keeping its processes. E2B has 2 vCPUs and at most 6 GiB.

### Idle sleep & background work

Idle shutdown rules are model-checked in `specs/SandboxLifecycle.tla`:

- **1 minute** after normal commands finish with nothing left running.
- **5 minutes** if a quiet background server or Chrome remains open.
- **20 minutes** after owner interaction in the live desktop or terminal.
- **Up to 2 hours** if background programs (excluding Chrome/desktop processes) sustain >10% of a vCPU, such as a long test suite.
- If a new tool arrives while the machine is saving, shutdown is interrupted cleanly.

## Sandbox providers & paired runners

A **target** decides *whose machine* (`sandbox` vs. `runner:<id>`). A **sandbox provider** decides *who runs the managed Linux VM* (`cloudflare`, `e2b`, or `sailbox`). All three share the same `Sandbox` orchestration, `pi-env` protocol, R2 workspace backups, and `Egress` policy.

```mermaid
flowchart LR
  Agent["Agent DO"]
  Sandbox["Sandbox Orchestrator<br/>Locks, Idle Alarm, R2 Backups, pi-env"]
  Egress["Stateless Egress<br/>Domain Policy + Credential Injection"]

  subgraph Managed["Managed Sandbox Providers"]
    CF["Cloudflare Containers<br/>Host-level HTTP/S intercept<br/>Desktop, Chrome, Portals, Antigravity"]
    E2B["E2B VMs<br/>Direct internet disabled<br/>Loopback proxy over guestTunnel<br/>Memory-preserving pause"]
    Sail["Sailbox Devboxes<br/>Direct internet disabled<br/>Loopback proxy over guestTunnel<br/>Usage-billed, memory sleep"]
  end

  subgraph Local["Owner's Machine"]
    RunnerDO["Runner DO (WS Hibernation)"]
    Daemon["Paired Runner Daemon<br/>Local OS user, zero inbound ports"]
  end

  Agent --> Sandbox
  Sandbox --> CF
  Sandbox -->|"via Egress"| E2B
  Sandbox -->|"via Egress"| Sail
  CF -.-> Egress
  E2B -.->|"guestTunnel stream"| Egress
  Sail -.->|"guestTunnel stream"| Egress

  Agent -->|"target: runner:id"| RunnerDO
  RunnerDO <-->|"outbound WSS"| Daemon
```

| Capability | Cloudflare Containers (default) | E2B | Sailbox | Paired Runner (`runner:<id>`) |
| --- | --- | --- | --- | --- |
| Files, bash, Pi, terminals, R2 backups | Yes | Yes | Yes | Local disk (no R2 workspace sync) |
| Proxied HTTP(S), `allowedDomains`, GitHub & secrets | Host-level intercept | Loopback proxy via `guestTunnel` | Loopback proxy via `guestTunnel` | Direct local network (no allowlist) |
| Knowledge base (`kb`) | Squashfs loop mount | Staged squashfs (`squashfuse`) | Staged squashfs (`squashfuse`) | Local environment |
| Memory-preserving idle pause | No (disk snapshot + R2) | Yes | Yes (7-day idle retention) | Runs while machine is on |
| Built-in skills (`/opt/skills`) | Preinstalled in image | Staged into guest (`/opt/skills`) | Staged into guest (`/opt/skills`) | Local environment |
| Desktop, Chrome, Chrome profiles, Portals, Antigravity | Yes | No | No | Local apps (no cloud desktop/portals) |
| Paired-runner network routing (`--share-network`) | Yes | No | No | Can *act* as the exit node |
| Billing model | Active container allocation | Active VM allocation estimate | Metered CPU + RAM + disk (sleeping free) | Your own hardware |

If your default provider is E2B or Sailbox, starting an agent that needs Cloudflare-only features (Chrome profile, network routing, or Antigravity) falls back automatically to Cloudflare; an explicit incompatible choice returns an error.

### Paired local runners

`cloud-agents runners add <id> --save && cloud-agents runner start <id>` connects your own computer over a single outbound WebSocket (`wss://…/runners/<id>/connect`) — no inbound ports, SSH, or VPN required.

- `Runner` DO increments an **epoch** on every reconnect or revoke, immediately closing all prior-epoch sessions.
- Starting a runner with `--share-network` lets Cloudflare sandboxes browse through your home/office network (`network_route` tool) when websites block datacenter IPs; credentials are never routed through a runner.

### Scheduled container jobs (without an agent)

For repeatable tasks like building a knowledge base squashfs (`pack-kb`) or syncing repositories without paying for model turns, `Job` Durable Objects run cron-scheduled containers directly:

- Defined via `cloud-agents jobs push jobs.json` (`src/job-spec.ts`).
- Isolated via `JobEgress` (strict per-job HTTPS domain and path-prefix rules).
- Enforces monthly container-hour budgets, supports optional 7-day `keepDisk` snapshots, lets scripts defer retries with exit code `79`, stores full logs in R2, and sends Slack alerts if a job fails or stops running.
