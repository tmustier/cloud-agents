# Objects

What exists in cloud-agents from the owner’s point of view, how the things relate, and how long each lasts. Definitions are in the [glossary](../glossary.md); states are in [agent-states.md](agent-states.md); how a message becomes work is in [turn-model.md](turn-model.md). This document owns the relationships and the limits.

## The picture

```mermaid
erDiagram
    WORKSPACE ||--o{ MEMBER : has
    MEMBER ||--o{ PROJECT : keeps
    MEMBER ||--o{ AGENT : owns
    PROJECT |o--o{ AGENT : holds
    PROJECT |o--o| REPOSITORY : "may be tied to"
    AGENT |o--o{ AGENT : starts
    AGENT ||--|| CONVERSATION : has
    AGENT |o--o| SANDBOX : "works in (or a runner)"
    CONVERSATION ||--o{ ENTRY : "is made of"
    AGENT ||--o{ QUESTION : "asks its owner"
    AGENT ||--o{ APPROVAL : "asks for"
    AGENT ||--o{ SCHEDULE : "set up"
    AGENT ||--o{ WATCH : "set up"
    AGENT ||--o{ PORTAL : opened
    AGENT ||--o{ LANDING : "committed to"
    AGENT ||--o{ FILE : "sent or was sent"
    AGENT ||--o| DRAFT : "has, per owner"
    AGENT |o--o{ SLACK_THREAD : "may be bound to"
    AGENT |o--o| PI_SESSION : "may be shown by"
```

## What carries the work

An agent is a continuing conversation with its own identity. Its **task** is the first request. Its **name** starts from that request, may be improved after the first answer and can be edited. A one-off question, a release watch and a daily check are all agents. The latter two can be idle without being finished. A project is a way to group work and optionally associate a repository, not a different kind of agent.

The agent, its current run and its machine have different lifetimes. A conversation can persist without a live sandbox. The page can show a saved change list when the machine is asleep. A new model request need not start the machine. A tool, a live app or the Desktop can start it. A paired runner uses its own files. A change in the working directory is not necessarily a commit, and a commit has not necessarily been pushed.

## Lifetimes

| Object | Starts with | What ends or changes it |
| --- | --- | --- |
| Project | A named project or a repository used for new work | Removing a project does not delete its conversations. Moving an agent can move its whole family and change sharing. |
| Agent and conversation | A start on the page, "Choose for me", Slack, CLI, Pi or by another agent. Pi can open an empty one. | Archive puts it out of the way. Restore or a message can make it active. Compaction changes model context, not visible history. |
| Entry | A message, result, event, compaction or marker in the ordered conversation | Work folding and loading earlier entries change visibility, not the original identity. |
| Run | Work accepted at rest, a wake or a retry | Answer, failure or interruption. A turn as a reader sees it is not necessarily one run. |
| Question | An explicit set from `ask_owner` (free text, 2–5 options with optional `shows` pictures or live pages, a one-time `fill` form, a `connect` sign-in card or a `secret` form) | Accepted answers or skips, an ordinary owner message, a replacement or withdrawal, or an interrupted run. Reading alone does not answer. Hidden `fill` values (`once:<field>`) expire after 15 minutes and work once on the named site. |
| Approval | A particular tool call | A decision (approve, refuse, or edited email approval), withdrawal or the 24-hour deadline. Identical arguments alone cannot identify two different tasks. Delivery and execution are separate. |
| Secret | Owner adds it in Settings, answers a `secret` ask, or the agent captures it from Chrome via `keep_secret` | Replaced by name or removed in Settings. Proxy (`request`), typed (`card`, `text`) and `keep_secret` values never enter the agent’s transcript. |
| Schedule | A due time and message, possibly with a script | A one-off fires, a recurring job is paused or resumed, or a stop or archive ends it. Ending it does not retract a delivered wake. |
| Watch | A specific GitHub target, Cloudflare Worker or paired runner | Terminal news where applicable (a runner watch wakes once when the runner connects), removal, agent Stop or Archive. |
| Portal | The owner’s agent registers an app on a port (Cloudflare sandbox) | Closed, agent stopped or archived. Machine sleep need not end the registration. Opening the app can start it again. |
| Landing | A reported branch | Its state can progress from local to pushed, merged, released or closed. It is independent of check notifications. |
| File | A person attaches it or an agent sends it | Removing a chip removes a reference from the draft. A sent attachment and a local working file have separate stores. |
| Draft | Writing in the new-agent box or an existing conversation | Sent or cleared. Pending sends are kept apart during delivery. Another writer has their own draft. |
| Sandbox | A task needs a machine (Cloudflare, E2B or Sailbox) | It can memory-pause (E2B/Sailbox), sleep, hand off to Cloudflare, or be replaced. A backup can be deleted after a week in the archive, or three days after a child last worked, independently of the conversation. |

## Sandboxes, providers and paired runners

An agent executes either in a cloud **sandbox** or on a **paired runner** (`runner:<id>`). Three cloud sandbox providers are supported:

- **Cloudflare** runs the full container image: Chrome, shared Desktop, built-in skills, portals, runner network routing and Antigravity.
- **E2B** and **Sailbox** run lighter Linux VMs with proxied HTTP(S), delegated credentials, GitHub, built-in skills (`/opt/skills`), knowledge base and memory pause/resume; they do not run Chrome profiles, Desktop, portals, network routing or Antigravity.

An owner can set a default sandbox provider in Settings, or run a temporary **sandbox trial** (`src/sandbox-trial.ts`) that assigns eligible new agents equally across Cloudflare, E2B and Sailbox (requiring both E2B and Sailbox keys; missing keys pause the trial and fall back to Cloudflare). If an E2B or Sailbox trial agent later invokes a Cloudflare-only feature (`desktop`, `preview`, `routing`, `antigravity` or `profile` — via `desktop_start`, desktop `ui`, browser sign-in/secret tools, opening a portal, choosing a Chrome profile, `network_route` or Antigravity), the Worker waits for in-flight coding tools to finish and hands the workspace off to a Cloudflare sandbox. Shell commands and reading `/opt/skills` stay on the assigned guest.

The sandbox can stop while the conversation stays open. Under the default idle policy (`src/cost-settings.ts`), a sandbox rests 1 minute after the last command (`quiet`), 5 minutes if a started program is still waiting (`programs`), and at least 20 minutes after the owner interacted with it or wrote to the agent (`used`). [Cost](../global/models-and-cost.md) lets the owner adjust all three. E2B and Sailbox sandboxes can memory-pause when idle instead of tearing down; Cloudflare sandboxes save a portable workspace backup and stop. Work in progress and CPU use postpone the idle check. A deliberate Stop or platform replacement is separate.

Cloudflare sandboxes adapt across **2, 3, 4, 6 or 8 GiB RAM** with four virtual CPUs, or **16 GiB** with eight, and **9 to 30 GB disk** (`src/sandbox-size.ts`). A project or an agent can pick a size instead. If an agent or its repository hit high usage or an OOM kill in the past week, the next sandbox starts larger, and eases back down by one memory step after three quieter runs of the agent (or 24 of the same project role). The owner does not pick that size in New thread.

Working files are backed up periodically (about every 10 minutes while working) and when saving on stop. Unchanged backup pieces are reused across saves. This is not a disk image of every running process. Git-ignored tool caches can be omitted, and a project with setup and a recognised locked npm or pnpm install can rebuild ignored dependencies rather than storing them in the portable copy. A **paired runner** acts directly on the owner’s own machine over an outbound tunnel and keeps no platform backup. [Archive](../chat/archiving.md) explains the separate clock for deleting old sandbox backups.

Source: `src/sandbox.ts`, `src/sandbox-provider.ts`, `src/sandbox-size.ts`, `src/sandbox-trial.ts`, `src/sandbox-rest.ts`, `src/cost-settings.ts`, `src/workspace-pack.ts`, `src/workspace-pieces.ts`.

## Models and capabilities

Agents can run on signed-in built-in providers (such as Anthropic Claude, OpenAI Codex, Azure, Amazon Bedrock, Google Vertex), Antigravity (Gemini), or custom API-key providers configured by the owner (`src/models.ts`). Capabilities vary by model:

- **Thinking / effort**: levels `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, plus **Persistent** on supported models (`openai-codex/gpt-6.3-astra`), which gives the agent a rolling 24-hour working budget renewed every 12 hours until verified or stopped.
- **Speed**: `standard`, `fast` (supported Claude and Codex models) and `ultrafast` (selected Codex models).
- **Audio and voice**: `openai-codex/gpt-6.3-astra` supports native audio listening via `read_audio` (WAV, MP3, M4A, WebM, Ogg up to 50 MiB; PCM WAV 25 ms–20 minutes). Live voice calls use Codex Live (`web/voice-call.ts`) and delegate tasks to agents.

## Parents and children

A child is another agent with its own timeline, expenses, work and waits. Its first answer has a route back to the requesting parent. A subsequent scheduled answer does not automatically go to the parent. Reading the parent normally reads finished reports below it, except for agents the owner addressed directly. A gated tool in a child still needs its owner’s decision. A child with an absent or archived parent can be a visible head in a different tree.

| Scope | Examples |
| --- | --- |
| Just this run | Square Stop, Try now, an operation’s failure or reply. |
| Just this agent | Rename, write, prompt, attach, open Desktop, look at one schedule, change model or modes. |
| This agent and below | Family Stop, Archive, Restore, changing sharing from that point. |
| Whole family, including ancestors and siblings | Moving to a project; family summary and quiet-archive eligibility. |
| This person and device | Focus position, key press, local Undo or remembered choice. Not all of these persist after a reload. |

## What is whose

Owner identity determines sign-ins, cost and approval authority. Workspace read and prompt access are distinct. Sharing does not create a personal copy of the agent’s machine, attention, approval controls or notifications. An owner’s budget and an agent’s reported cost are not the same as the provider’s remaining subscription.

## Limits and numbers

| Display | What sets it |
| --- | --- |
| Automatic name | Up to the first 60 characters of the task before the optional voice transcript. The judge’s replacement is also bounded. |
| Line and suggestions | At most 120 characters for the line and three suggested replies up to 60 characters each. A list preview is not a reply button. |
| Questions | Up to 10 per current set. Free text, 2–5 options, or up to 10 with `multiple`, of which several can be chosen (labels up to 60 chars, `about` up to 160, `effect`/`why` up to 300), or a `fill` (1–6 fields: `text`, `password`, `code`, `select`, `multi_select`), `connect` or `secret` card. |
| Context | The measured model’s compaction threshold where set, otherwise its window. A million-token model compacts at 500,000 (except Antigravity, which compacts its own). |
| Quiet, archive and backups | Three days folds quiet Done rows in Threads while a far-off wait lives under Scheduled. The two-day quiet sweep and a separate week of backup retention (three days for a child after it last worked) start at different events. |
| Page storage and refresh | See [navigation](navigation.md) for in-memory, device and Worker state, and [turns](turn-model.md) for holds and alerts. |

Source: `src/protocol.ts`, `src/control.ts`, `src/agent.ts`, `src/agent-rows.ts`, `src/asks.ts`, `src/fill-ask.ts`, `src/connect-ask.ts`, `src/secret-ask.ts`, `src/keep-secret.ts`, `src/models.ts`, `src/audio.ts`, `src/outcome.ts`, `src/quiet.ts`, `src/approvals.ts`, `src/sharing.ts`, `web/sections.ts`, `web/chat.tsx`.
