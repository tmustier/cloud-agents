# cloud-agents Guide

> **Snapshot notice:** This guide describes the architecture and behavior of `cloud-agents` as of commit `dcf82075`. For exhaustive CLI flags, environment variables, and deployment commands, see [docs/reference.md](../reference.md).

`cloud-agents` is a self-hosted control plane for durable [Pi](https://pi.dev) agents on Cloudflare Workers, Durable Objects, and Containers.

You start an agent from your phone, browser, CLI, Slack, or Pi. Each agent keeps its conversation state in a Durable Object, runs tools in a managed Linux sandbox (or on a paired machine of your own), pauses cleanly while waiting for approvals or external events, and wakes up on GitHub webhooks, schedules, or Cloudflare Worker errors — even when your laptop is shut.

## Reading map

| Guide | What you will learn |
| --- | --- |
| [Architecture](architecture.md) | The 7 Durable Objects, 3 containers, stateless `Egress` proxy, storage layout, auth surfaces, `Sessions` SQL analytics, and core trust boundaries. |
| [Agents & Sandboxes](agents-and-sandboxes.md) | How the durable agent loop, multi-agent fleets, workspace backups, adaptive sizing, idle sleep, Fast Starts, Chrome profiles, KB squashfs, Cloudflare vs. E2B vs. Sailbox, scheduled jobs, and paired runners work. |
| [Credentials & Egress](credentials-and-egress.md) | How `Control` and `Egress` keep raw tokens out of sandboxes, secret types (`--host`, `--env`, `--card`, `--typed`, `keep_secret`), the Antigravity exception, the Cloudflare deploy guard, and test-copy `/model-proxy/`. |
| [Interfaces & Voice](interfaces-and-voice.md) | The mobile-first PWA (Focus, structured questions, live Plan, native UI views, Portals), CLI, Slack, Pi Roam, the three voice modes, and multi-topic "Choose for me" routing. |
| [Connectors & Approvals](connectors-and-approvals.md) | Built-in connectors, the 160+ OAuth MCP directory, Google Workspace MCP, the dedicated Gmail Send button, exact-version approval cards, and agent-assisted account setup. |

## Related documentation

- [README.md](../../README.md) — overview, design choices, quick start, cost estimates, and acknowledgments.
- [docs/reference.md](../reference.md) — full operational reference (CLI commands, env vars, Workers Builds releases, test copies).
- [SECURITY.md](../../SECURITY.md) — trust model, non-boundaries, and vulnerability reporting.
- [docs/sandbox-providers.md](../sandbox-providers.md) — detailed notes on Cloudflare Containers, E2B, and Sailbox.
- [docs/build-trust.md](../build-trust.md) — dependency lockfiles, container image digests, and release trust.
- [specs/README.md](../../specs/README.md) — TLA+ formal models (`SandboxLifecycle`, `AgentOrchestration`, `ApprovalLifecycle`, `ScheduleLifecycle`) and concurrency tests.
- [docs/architecture.html](../architecture.html) — standalone interactive architecture & statechart viewer (open locally in a browser).
