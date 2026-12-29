# How cloud-agents behaves

**28 December 2026 · [reviewed app `71e0f83`](https://github.com/tmustier/cloud-agents/commit/71e0f83), updated for [Scheduled](chat/watches-schedules-portals.md), [scrolling Settings](global/settings.md), [phone +](start/new-agent.md) and the [follow-up fixes](verification/README.md#after-the-main-review)**

An agent is a conversation that can keep working when nobody has it open. Its run can end before its answer is assessed. A watch can outlive the run. A child can ask a question after its parent has finished. Those distinctions explain much of what appears in the list.

- **What was wrong?** [Triage](bug-triage.md) · [The 149 reconsidered reports](remaining.md). The 469 headings were **425 findings** and 44 state-machine entries. Of those findings, **202 were fixed**, 63 no longer applied, 34 duplicated others, 125 describe behaviour kept for now and one is partly fixed (dense touch targets, PD-16). All 25 additional findings were fixed. These are reports, not counts of separate changes.
- **Where is the behaviour defined?** [Glossary](glossary.md) · [State machines](state-machines.md) · [What survives an interruption](cross-cutting/interrupts.md).
- **How do we know?** [Checks, reproductions and limits](verification/README.md) distinguish the preview, offline Worker, real test deployment and code reading.

## Start with a question

| If you are wondering… | Follow the interaction |
| --- | --- |
| Why is this in Needs you, Ready or neither? | [Agent states](foundations/agent-states.md) → [List](list/list.md) → [Children](list/child-agents.md). The count is of families. Reading can dismiss an inference, not an explicit question or approval. |
| Did it receive my message? | [Writing](chat/composing.md) → [Sending, steering and queueing](chat/sending.md) → [A turn from start to finish](foundations/turn-model.md). Acceptance is not consumption. |
| Which Yes is this? | [From a row to the question](list/answers-from-the-list.md) → [Questions and suggested replies](chat/next-steps.md) or [Approvals](chat/approvals.md). Approvals authorise particular tool calls. |
| What happens if I stop or archive it? | [Run and family Stop](chat/sending.md) → [Archive and Restore](chat/archiving.md) → [Watches and schedules](chat/watches-schedules-portals.md). Undo prevents a request. Restore cannot recreate work already ended. |
| Who sees the result? | [Sharing](chat/sharing.md) → [Notifications](global/notifications.md) → [Slack](interfaces/slack.md). The person writing is not necessarily the owner. |

## Coverage

| Part of the experience | Documents |
| --- | --- |
| Concepts | [Objects and lifetimes](foundations/objects.md) · [States](foundations/agent-states.md) · [Turns](foundations/turn-model.md) · [Addresses, history and storage](foundations/navigation.md) |
| Finding work | [Focus, Scheduled, Archive and the menu](list/places.md) · [List and groups](list/list.md) · [Row swipes and pointer actions](list/row-swipes.md) · [Children](list/child-agents.md) · [Questions from the list](list/answers-from-the-list.md) |
| Starting work | [New agent](start/new-agent.md) · [Projects and moving a family](chat/projects.md) |
| Chat | [Composing](chat/composing.md) · [Sending](chat/sending.md) · [Transcript](chat/transcript.md) · [Files, comparisons, maps and live pages](chat/made-things.md) |
| Acting on the result | [Approvals](chat/approvals.md) · [Questions and next steps](chat/next-steps.md) · [Changed files and line comments](chat/changes.md) |
| Managing work | [Header and menu](chat/header-and-menu.md) · [Archive](chat/archiving.md) · [Sharing](chat/sharing.md) · [Model, context and cost](chat/model-context-cost.md) |
| Beyond the conversation | [Watches, schedules and ports](chat/watches-schedules-portals.md) · [Desktop and portals](chat/portal-and-desktop.md) |
| Whole app | [Search, actions and shortcuts](global/palette-and-shortcuts.md) · [Settings](global/settings.md) · [Models and Cost](global/models-and-cost.md) · [Notifications](global/notifications.md) |
| Other ways in | [Command line](interfaces/cli.md) · [Slack](interfaces/slack.md) · [Pi plugin](interfaces/pi-plugin.md) · [What the agent knows](interfaces/agent-instructions.md) |
| Across features | [Interrupts](cross-cutting/interrupts.md) · [Phone and desktop](cross-cutting/phone-and-desktop.md) |

## Reading the evidence

The method follows [Steve Ruiz’s product-description skill](https://gist.github.com/steveruizok/83ae5c53f2784ebf8f5fe0a3fb94480f): start with an action a person can take, follow the immediate and delayed effects, then change the device, access, timing or other participant. A phone losing its connection just after Send is different from a refusal just before Send. Code references are relative to the repository root, except where a client folder is named.

The [26 December notes](raw/) are the source record at `503c472`, including old labels, proposed changes and behaviour no longer present. The [verdicts](verdicts/) answer those notes one ID at a time. Some feature documents end with the particular revision examined in that area. Shared behaviour and concurrent changes through the revision above are covered by the cross-cutting documents and the integrated checks. [Selected phone views from the update](pictures/current/) supplement the original examples. A screenshot establishes one state, not every transition or today’s exact styling.
