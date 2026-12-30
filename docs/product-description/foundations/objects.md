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
| Agent and conversation | A start on the page, Slack, CLI, Pi or by another agent. Pi can open an empty one. | Archive puts it out of the way. Restore or a message can make it active. Compaction changes model context, not visible history. |
| Entry | A message, result, event or marker in the ordered conversation | Work folding and loading earlier entries change visibility, not the original identity. |
| Run | Work accepted at rest, a wake or a retry | Answer, failure or interruption. A turn as a reader sees it is not necessarily one run. |
| Question | An explicit set from the agent | Accepted answers or skips, an ordinary owner message, a replacement or withdrawal, or an interrupted run. Reading alone does not answer. |
| Approval | A particular tool call | A decision, withdrawal or the 24-hour deadline. Identical arguments alone cannot identify two different tasks. Delivery and execution are separate. |
| Schedule | A due time and message, possibly with a script | A one-off fires, a recurring job is paused or resumed, or a stop or archive ends it. Ending it does not retract a delivered wake. |
| Watch | A specific GitHub target or Worker | Terminal news where applicable, removal, agent Stop or Archive. |
| Portal | The owner’s agent registers an app on a port | Closed, agent stopped or archived. Machine sleep need not end the registration. Opening the app can start it again. |
| Landing | A reported branch | Its state can progress from local to pushed, merged, released or closed. It is independent of check notifications. |
| File | A person attaches it or an agent sends it | Removing a chip removes a reference from the draft. A sent attachment and a local working file have separate stores. |
| Draft | Writing in the new-agent box or an existing conversation | Sent or cleared. Pending sends are kept apart during delivery. Another writer has their own draft. |
| Sandbox | A task needs a machine | It can sleep or be replaced. A backup can be deleted after a week in the archive, or three days after a child last worked, independently of the conversation. |

## When the machine goes away

The sandbox can stop while the conversation stays open. The ordinary idle check is a minute after the last work, or five minutes if a program such as a server was left waiting. [Cost](../global/models-and-cost.md) has settings for both. A recent interaction with the machine or a message to the agent keeps it around for at least 20 minutes under this idle policy. Work in progress and CPU use can postpone the check. A deliberate Stop or the platform replacing a machine is different.

The usual sandbox has four virtual CPUs, 2 GiB memory and 9 GB disk. If the agent or its repository needed more in the past week, the next sandbox can start with 3 GiB and 10 GB or 6 GiB and 12 GB instead. The owner does not pick that size in New agent.

Working files are backed up periodically, normally every ten minutes while working, and when saving on stop. An unchanged portable backup can be reused. This is not a disk image of every running process. Git-ignored tool caches can be omitted. A project with setup and a recognised locked npm or pnpm install can rebuild ignored dependencies rather than storing them in the portable copy. A runner works on the paired machine’s own files. [Archive](../chat/archiving.md) explains the separate clock for deleting old sandbox backups.

Source: `src/sandbox.ts` (`rest`, `outgrew`, `isStillBig`, `saveWorkspace`), `src/workspace-pack.ts`, `test/workspace-pack.test.ts`.

## Parents and children

A child is another agent with its own timeline, expenses, work and waits. Its first answer has a route back to the requesting parent. A subsequent scheduled answer does not automatically go to the parent. Reading the parent normally reads finished reports below it, except for agents the owner addressed directly. A gated tool in a child still needs its owner’s decision. A child with an absent or archived parent can be a visible head in a different tree.

| Scope | Examples |
| --- | --- |
| Just this run | Square Stop, an operation’s failure or reply. |
| Just this agent | Rename, write, prompt, attach, open Desktop, look at one schedule, change model. |
| This agent and below | Family Stop, Archive, Restore, changing sharing from that point. |
| Whole family, including ancestors and siblings | Moving to a project; family summary and quiet-archive eligibility. |
| This person and device | A focus, key press, local Undo or remembered choice. Not all of these persist after a reload. |

## What is whose

Owner identity determines sign-ins, cost and approval authority. Workspace read and prompt access are distinct. Sharing does not create a personal copy of the agent’s machine, attention, approval controls or notifications. An owner’s budget and an agent’s reported cost are not the same as the provider’s remaining subscription.

## Limits and numbers

| Display | What sets it |
| --- | --- |
| Automatic name | Up to the first 60 characters of the task before the optional voice transcript. The judge’s replacement is also bounded. |
| Line and suggestions | At most 120 characters for the line and three suggested replies up to 60 characters each. A list preview is not a reply button. |
| Questions | Up to ten per current set. Free text, or two to five options with optional effects. |
| Context | The measured model’s compaction threshold where set, otherwise its window. A million-token model can compact at 500,000. |
| Quiet, archive and backups | Three days can fold quiet Done rows while a far-off wait is under Scheduled. The seven-day quiet sweep and a separate week of backup retention start at different events. |
| Page storage and refresh | See [navigation](navigation.md) for in-memory, session and Worker state, and [turns](turn-model.md) for holds and alerts. |

Source: `src/protocol.ts`, `src/control.ts`, `src/agent.ts`, `src/agent-rows.ts`, `src/asks.ts`, `src/outcome.ts`, `src/quiet.ts`, `src/approvals.ts`, `src/sharing.ts`, `web/sections.ts`, `web/chat.tsx`. [Verification](../verification/README.md).
