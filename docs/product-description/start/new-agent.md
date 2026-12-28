# Starting a new agent

## Summary

“New agent” is a task box and a settings card, not yet a conversation. + in the list starts here. + in the box attaches files. A project and a model are choices for the eventual start, not different drafts.

## The simple case

Type a task. Open Project, press “New project”, enter “Garden” and press “Make it”. The picker says “Garden”, the task is still there and no run has begun. Press Send. “Starting agent…” appears until the chat takes over. On a slow connection opening another chat meanwhile keeps that other chat open.

## The interaction, event by event

### Starting

On a phone the list opens first; from 860 px the right side of `/` is already “New agent”. + opens `/new`. A chosen project, a drop of + on a filter, or the current-project shortcut opens a specific place instead. An explicit “No project” overrides the remembered place. The same “Describe a task” draft comes back at all these addresses.

The card shows Project, Model and available thinking and speed choices. Project offers “No project”, existing projects with repository notes and then “Repositories” not already represented. Search tests every space-separated word against name and note, ignoring case. “New project” stays available and a search without results offers to make that name. Creating it here gives it no repository. The project is saved even if the owner never starts the task.

A list tap and a drag are distinct: 8 px with a mouse or 28 px by touch starts dragging. Releasing on a project picks its address. Moving near the list edge after leaving the edges scrolls. Escape cancels an active drag. A touch that slides slightly but lifts in or near the button can still be a tap.

### Ending at once

Empty text, an upload still in progress, recording or a mismatched audio model can prevent send. A missing model provider points to Settings. A failed place lookup says which list failed, keeps any available data and offers “Try again”. An unresolved explicit destination requires choosing a project or “No project”, not a silent fallback to the previous one.

### Becoming a run

Send commits the displayed task, completed file IDs, model, thinking, speed and place. Creating in a bare repository can create a project. Settings are inert during submission. The message box is read-only. Leaving is not cancellation. If the same tab opens a new-agent view before the request settles, it sees the pending heading without a second editable copy of that draft.

### While the agent works

The agent can already be running before its chat opens. The page refreshes the list after the start returns. The chat replaces the starting address only if the original form is still there at that address. Voice has its own path: the first spoken task starts the agent without consuming the written draft; later speech can follow it into chat.

### When it ends

Success clears the submitted draft. Failure leaves it for another try. Repeating the same typed request in the same tab reuses its request ID even after reload; changing any submitted input starts a distinct request. A lost answer is not proof that the first agent was never made. The first name uses up to 60 characters of the task; a judged title can replace it while it still matches the automatic name.

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> Naming: new project
    Naming --> Draft: cancel or make
    Draft --> Starting: send
    Starting --> Draft: failed
    Starting --> Chat: accepted here
    Starting --> Elsewhere: leave
    Elsewhere --> Elsewhere: accepted in background
```

Source: `web/new-agent.tsx`, `web/project-picker.tsx`, `web/last-choice.ts`, `web/model-picker.tsx`, `web/message-box.tsx`, `web/draft.ts`, `web/drag-new.ts`, `web/hooks.ts`, `src/control.ts`, `src/outcome.ts`, `test/offline.e2e.test.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Phone + or wide right pane | The address and width decide which view is visible. |
| The agent’s state | No agent exists yet | A created agent can start work before the list refresh. |
| Whose agent | Starting makes the owner’s agent | Project or workspace defaults can share it. |
| Kind of agent | Project, repository or neither | Branch, runner and network controls are not on this screen. |
| Keys held | Enter or modified Enter by pointer | Enter in project naming submits only that form. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | No Stop for an unsubmitted task | Once listed, stop from the agent’s chat. |
| Another message | Edit the draft | A second new-agent form waits for this start; chat supports follow-ups. |
| Go elsewhere | A single draft follows the owner | A late answer does not take over another chat. |
| Agent finishes, asks or fails | Other agents remain live | The new one can finish before opening. |
| Another approval or question | No approval required just to type | An approval may surface in the list. |
| Another wake | Other agents can wake | The newly made agent has its own work. |
| Reload | The tab restores the draft | Retrying unchanged uses the same ID, not automatic resubmission. |
| Hide and return | Drafts are saved on hide | The Worker can accept while hidden. |
| Network loss | Cached choices may be visible | An ambiguous timeout leaves a retryable draft. |
| Sign-in ends | Reopen after signing in | Check the list before changing a failed request. |
| Another device or member | The remote draft can be newer | Different tabs do not share a pending lock. |
| Target changes | A deleted project can be refused | Later project edits do not reconfigure a submitted agent. |
| Window or touch changes | A cancelled drag does not navigate | Widening the list can show New agent again. |

## Interactions with other systems

**Access and sharing.** The owner starts under their account. Project sharing applies to the new family.

**What is kept, and where.** The tab stores the draft at once and normally saves it to the Worker after 700 ms. It keeps the latest start fingerprint and ID while awaiting success. Place marks and recent model choices are device-local.

**Parents and children.** This screen starts a head. Child agents are started from another agent.

**Archived agents.** Archived projects are not a separate picker category; an empty project is still selectable.

**Offline and reconnection.** Project and repository reads can fail separately. A missing saved choice after a successful refresh can revert to No project.

**Other devices and members.** An untouched box can adopt a newer remote draft. An independently submitted copy in another tab is not a same-tab retry.

**Notifications and unread.** Creating an agent is not itself a notification.

**Slack, the command line and Pi.** Other starting interfaces have options the card lacks. Their agents can still appear in this list.

**Phone and desktop.** The phone keyboard may open before the composer mounts. The wide page keeps the list available.

**Keyboard and assistive technology.** The start heading announces changes politely. Alt+Shift+Enter in an owned chat with no project opens the explicit no-project form.

## Edge cases

Picking a project writes the preference; arriving by project address does not itself pick a new default. A model remembered elsewhere can change what a reloaded draft would use. Persistent thinking is for one conversation. A second attempt with changed settings can make another agent if the first actually succeeded.

## Open questions and verification

Seen on wide preview: named a project while text was present, confirmed no navigation, delayed a start and opened another chat. Tested request identity and return during a pending start in the offline suite. No physical iOS keyboard or cross-device race tested.

Verified against tmustier/cloud-agents commit `5985339`.
