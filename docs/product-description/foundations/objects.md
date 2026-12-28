# Objects

What exists in cloud-agents from the owner's point of view, how the things relate, and how long each lasts. Definitions are in the [glossary](../glossary.md); states are in [agent-states.md](agent-states.md); how a message becomes work is in [turn-model.md](turn-model.md). This document owns the relationships and the limits.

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
    AGENT ||--o{ APPROVAL : "asks for"
    AGENT ||--o{ SCHEDULE : "set up"
    AGENT ||--o{ WATCH : "set up"
    AGENT ||--o{ PORTAL : opened
    AGENT ||--o{ LANDING : "committed to"
    AGENT ||--o{ FILE : "sent or was sent"
    AGENT ||--o| DRAFT : "has, per owner"
    AGENT |o--o| SLACK_THREAD : "may be bound to"
    AGENT |o--o| PI_SESSION : "may be shown by"
```

## One object carries everything

An **agent** is the only thing the owner can open. There is no separate object for a task, a job, a pull request, a machine, a conversation or a scheduled routine; each of those is an agent or a property of one. That has consequences visible everywhere:

- A long-lived routine ("Morning sign-ups", woken every weekday at 08:00) and a one-shot question ("Trains to Lisbon") are the same kind of row, told apart only by a small calendar sign.
- A pull request exists in the page only as a *landing* label on the row of the agent that opened it ("PR 41 open") and as a *watch* chip. Two agents that worked on the same branch each show it.
- The machine (*sandbox*) has no presence in the list at all. Whether it is awake, asleep or was replaced is visible only through the Desktop, a tool result in the conversation, or the CLI (`[… sandbox]`).
- Cost is per agent ("Cost so far" in the chat, "Tokens and cost") and summed per day and model on Usage; a family's cost is the sum of separate rows.
- What an agent *is for* is its *task*, which is simply its first message; the *name* is derived from it. Nothing else records intent, so an agent whose purpose changed over twenty messages still carries the first one as its task (it feeds the judge and the search).

## Lifetimes

| Object | Begins | Ends | Notes |
| --- | --- | --- | --- |
| Agent | a first message from the page, Slack, CLI, Pi or `agent_start`; or opened empty from Pi | never; *archived* is the furthest it goes | archived ones can be written to and come back |
| Project | made in Settings or in the new-agent screen | deleted in Settings; its agents then belong to none | a project tied to a repository is where agents started in that repository land by default |
| Conversation | with the agent | never | *compacting* keeps the entries visible |
| Run | a message accepted while at rest, or a *wake* | answered, failed or stopped | see [turn-model.md](turn-model.md) |
| Approval | a gated tool call | decided, or 24 hours | one per exact tool-and-arguments; the same call asked twice shares a key |
| Schedule | the agent's `schedule` tool | the agent ends it, the owner presses the chip's ×, a one-off fires, the agent is archived or stopped as a whole | not restored with the agent |
| Watch | `github_watch` / `worker_watch` | the watched thing is merged or closed, checks finish (for a commit), the owner presses ×, the agent is archived or stopped as a whole | not restored |
| Portal | the agent's `portal` tool | the agent closes it, the owner presses ×, the sandbox stops, the agent is archived or stopped as a whole | owner only |
| Landing | the sandbox reports a branch ending in the agent's commit | never removed; becomes *over* | at most 30 branches per agent |
| File | attached by a person, or `send_file` | never | |
| Draft | first keystroke in a message box | sent, or emptied | per agent, shared across the owner's devices |
| Sandbox | first tool use | sleeps when the agent rests; can be replaced at any time, restoring the last backup (about every 10 minutes while working, and at the end of a run) | |

## Parents and children

An agent started by another agent keeps a link to it. The link shows in four places: the list folds children under the parent's row; the chat's title has the parent's name above the child's as a link; the parent's conversation has, under the turn that started them, a line per child (behind "Started *N* agents" when there are two or more) and, at its very end, a second fold "*N* agents · …"; both follow the list's 5-second read; and a child's result comes back into the parent's conversation as a *report* row.

Rules:

- A child lands in its parent's project and is shared the same way at start. Later, sharing changed on a child applies to it and below only, while moving any member re-shares the whole family.
- A child's runs are not *owed* to the owner, so children are silent: no unread, no needs-you, no alerts, unless a person writes to one.
- Archive and restore act on a parent with everything below it. Stop has both forms (the run of one agent; an agent "and its agents").
- A child whose parent is not in the same list (the parent is archived and the child is not, or the reverse) is shown as a root.
- There is no limit on depth in the page; rows are indented one level per generation inside the fold.
- The family is the unit for the *mark*, the filters, *resting*, the landing label and auto-archive. The head agent is the unit for the name, the line, the time and the signs.

## What is whose

Everything about attention is private to the owner: unread, needs you, replies, pin, approvals, portals, seen. A *member* who opens a shared agent sees the conversation, the changes, usage, and (if allowed to prompt) the message box and Stop. They do not get: approvals (they cannot approve), the ⋯ menu's actions other than "Tokens and cost", model and thinking, chips, Desktop, archiving, or any signal that the agent answered them.

## Limits and numbers

| What | Value | Where it shows |
| --- | --- | --- |
| Automatic name | first 60 characters of the task | every row until the first run ends |
| Judge's title | 2 to 6 words | the name, once |
| Status line | at most 12 words, 120 characters | the row |
| Suggested replies | at most 3, each at most 60 characters; "Yes"/"No" exactly for a yes-no question | under the row (Yes/No only) and above the message box |
| Approval wait | 24 hours | "Refused if you don't answer by …" |
| Quiet | 3 days | "*N* quiet" |
| Auto-archive | 7 days | the agent moves to "Archived" |
| Chats kept in a tab | 30 | reopening one is instant |
| Chats fetched ahead | the 4 most recent unread | opening them is instant |
| List refresh | every 5 seconds while visible | |
| Search results | 30 agents, newest message of each, 16 words around the match | the palette |
| Slack alert text | 2,500 characters of the answer's end; `alert_owner` 3,000 | Slack |

Source: `src/protocol.ts`, `src/control.ts`, `src/outcome.ts`, `src/quiet.ts`, `src/approvals.ts`, `src/landing.ts`, `src/sharing.ts`, `src/said.ts`, `web/kept.ts`, `web/hooks.ts`, `web/agent-list.tsx`, `clients/pi-roam/agent-groups.ts`.

## Open questions and verification

- Read from code; the relationships were not each exercised by hand. The watch end conditions are taken from the `github_watch` tool's description and are detailed in [chat/watches-schedules-portals.md](../chat/watches-schedules-portals.md).
- The task never changes after the first message, yet the judge reads it on every run to write the status line. For a long-lived agent this may skew the line; worth a product call.
- A pull request has no object of its own, so two agents on one branch both claim it and "done" is computed per family from whichever landings its members reported.

Verified against tmustier/cloud-agents commit `503c472`
