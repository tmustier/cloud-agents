# Starting a new agent

## Summary

“New thread” is a task box with its settings, not yet a conversation: a card of them on a wide screen, chips above the box on a phone. `+` in the list starts here; `+` inside the message box attaches files. Place, model, sandbox or runner, working folder and Chrome profile are choices for the eventual start, not separate drafts.

## The simple case

Type a task. Open Project, press “New project”, enter “Garden” and press “Create”. The picker says “Garden”, the task is still there and no run has begun. Press Send. A phone returns to the list at once, with the new agent under Working and “Sending…” beside it until the Worker confirms it. On a wide screen the same row appears in the list, and “Starting agent…” stays on screen until the chat takes over. Opening another chat on a slow connection keeps that other chat open.

## The interaction, event by event

### Starting

On a phone the list opens first; from 860 px the right side of `/` is already “New thread”. `+` opens `/new`. A picked project filter, a dragged `+` dropped on a project pill, or a project shortcut opens `/new?project=<id>` (or `/new?project=none` for an explicit “No project”, overriding the remembered place). The same “Describe a task” draft is shared across all of these addresses.

On a wide screen the cloud of the app’s icon peeks over the top of the settings card; on a phone it sits whole in the room above the chips, and is hidden when less than 160 px of it remain. Its eyes follow the text cursor and mouse, and it hops with glad eyes while an agent starts. It gives way to a notice above the card, stays still with reduced motion, and is hidden from screen readers.

On a phone the settings are chips in one row directly above the message box, in reach while the keyboard is up: the project and the model by name, the model with its thinking level (“Claude Opus 5.6 Low”), and an icon each for the sandbox or runner, the working folder and the Chrome profile when they apply. A long name is shortened; the project keeps up to 45% of the row. Each chip opens its list as a sheet with a search field. When the keyboard is up it stays up and the sheet’s search field has the cursor; on a phone on its side the sheet opens without the keyboard. The project’s list has the repository under each name. Closing a sheet returns the cursor and the keyboard to the task.

The settings offer:

- **Project (`ProjectPicker`)**: **Choose for me** (the default when no last place is remembered), **No project**, existing projects ordered by most recent use (with repository notes), and **Repositories** not already represented by a project. Search matches every space-separated word against name and note, ignoring case. “New project” creates a project inline (with no repository until added in Settings) and selects it; the project is saved even if no task is started.
  - Choosing **Choose for me** sends the message through multi-item triage (`api.say`): the Worker splits what was written into parts, routes each to an existing thread or a new thread, and answers questions about open threads inline. The picked model does this in one short request (for an Antigravity model, the default among the other connected models); if it fails, the whole message starts one new thread. Results appear under **Just sent** at the top of [the list](../list/list.md) for up to 10 minutes, with a “Change” picker to reroute or take back any part. While on “Choose for me”, the working folder and Chrome profile lines are hidden (and the Sandbox line is hidden unless paired runners exist).
- **Model, thinking and speed (`ModelPicker`)**: shows “Your picks” at the top and, when more than one provider is enabled, a provider directory below with plan usage indicators and folded “Older models”. When a model has more than one thinking level or speed, segmented controls appear directly in the card on a wide screen and at the foot of the model’s sheet on a phone, where picking one leaves the sheet open. Switching models fits the previous thinking level and speed to the nearest supported option.
- **Sandbox or runner (`SandboxPicker`)**: shown whenever not on “Choose for me”, or whenever paired runners exist. Offers **Use my default** (or **Automatic** during an active timed sandbox trial that assigns Cloudflare, E2B and Sailbox equally), **Cloudflare** (full sandbox with direct internet, desktop, Chrome profiles, previews, runner routing and Antigravity), **E2B** and **Sailbox** (proxied HTTP/HTTPS with built-in skills and memory pause; disabled when their API key is missing in Settings → Platform keys, or when a Chrome profile or Antigravity model is chosen), and active unrevoked **Runners** (online ones first, with online/offline status, hostname and default folder). Picking a sandbox or runner switches off “Choose for me” to “No project”. Picking a runner clears any Chrome profile and switches a repository-backed project to “No project”; an offline runner shows a quiet notice.
- **Working folder (`RunnerFolderPicker`)**: shown when a paired runner is selected (and not on “Choose for me”). Optionally overrides the runner’s default working folder.
- **Chrome profile (`ProfilePicker`)**: shown when not on “Choose for me”, not targeting a runner, and at least one saved Chrome profile exists. Offers “No Chrome profile”, saved profiles, and inline “New profile” creation (3 to 32 letters, digits or hyphens).

### Phone `+` and wide-screen drag

On a phone, tapping the bottom-right `+` opens New thread. Holding it for 260 ms or sliding 28 px by touch (8 px with a mouse) opens project choices upwards from the thumb: recent projects from the list, other projects known to this device, and “No project”. A supporting phone ticks when the menu opens and as the finger crosses each project. Lift level with a name to open New thread there; lift on `+` to leave the menu open for a tap. Arrow keys move among them; Escape, pressing outside or pressing the close button dismisses it. With no known projects, tapping still opens New thread. Swiping a list row hides `+`.

Pulling `+` to the left on a phone (past 76 px) starts by voice without leaving the list or Focus. The `+` stretches into a bar and a sleeping cloud rises behind it. Held there for 500 ms once the microphone is recording, the cloud wakes with a tick and live words appear under the target’s name (the active project filter in Threads, or “Choose for me” when none is picked). Sliding back below 52 px pauses it; releasing while listening flies the cloud to the new row’s working mark and sends the whole recording. Letting go before it wakes, or after sliding back, starts nothing. Silence starts nothing and says so. If the start is refused, the words stay in the list as “Not sent”; if the phone interrupts the touch or transcription fails, the audio recording is placed in New thread. Voice pulls use the last-picked model.

On a wide screen, `+` sits in the list bar. Dragging 8 px with a mouse or 28 px by touch lets you drop it onto a project filter pill to open New thread in that project, edge-scrolling the list once the pointer has left the edges. Escape cancels an active drag and ignores the click that follows.

### Ending at once

Empty text, a failed upload, active recording, a missing model provider (which links to Models), or an unresolved explicit destination (“Choose a project or No project before starting”) prevents sending. A configuration conflict — such as an Antigravity model on E2B, Sailbox or a runner, a Chrome profile on E2B or Sailbox, or a repository on a runner — shows an alert and blocks starting until resolved. A failed project or repository lookup names which list failed, keeps any loaded data, and offers “Try again”.

### Becoming a run

Send commits the task, uploaded file IDs, model, thinking, speed, place, and any chosen sandbox provider, runner target, working folder or Chrome profile. Starting in a bare repository can create a project for it. On a wide screen (or during a voice call), settings become inert and the heading reads “Starting agent…” until confirmed. On a phone outside a voice call, Send returns to the list immediately; leaving is not cancellation.

### While the agent works

On a phone, the list scrolls to the new temporary row if it is out of sight, showing “Sending…” (or “Waiting” with the reason, such as “Waiting for a connection”, when held offline in the outbox). Pressing a starting row opens a loading view showing the task; if it is waiting on a connection, an “Edit” link takes it back into New thread. Once confirmed, the row seamlessly adopts the real agent ID and any open starting view redirects to `/a/<id>`. A second `+` opens a fresh box for another task immediately. A start that is refused stays in the list under Needs you as “Not sent” with the reason, and in Focus as a card, also after the app was closed; a toast says so and opens it. Its screen and its card offer “Try again”, which sends the same request again, “Edit”, which takes it back into New thread before whatever is written there, and “Delete”, with Undo. New thread stays free meanwhile, and several can wait like this. On a wide screen a task that has to wait goes to the list in the same way, and New thread is free for the next one. Once it has started, its chat opens if New thread was left untouched meanwhile; if something was pressed or written there, New thread stays.

The agent can already be running before its chat opens. On a wide screen, the chat replaces the New thread URL only if the user is still on that exact New thread address. Voice calls have their own path: the first spoken task starts the agent without consuming the written draft, and later speech follows it into chat.

### When it ends

Success clears the submitted draft. What is missing on the screen itself, such as a project, leaves it in the box; a refusal by the Worker or a file that could not go up keeps the task in the list as “Not sent” (`setAside` in `web/outbox.ts`). Draft sends carry a deterministic request ID (`new:<key>:<sha256>`) over the task and settings, so an unchanged retry deduplicates cleanly while changing a setting creates a new request identity. On reload, a matching accepted start clears the pending recovery entry. The initial name uses up to 60 characters of the task; a generated title can replace it while it still matches the automatic name.

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> Naming: new project or profile
    Naming --> Draft: cancel or create
    Draft --> Starting: send
    Starting --> NotSent: refused
    NotSent --> Starting: try again
    NotSent --> Draft: edit
    NotSent --> [*]: delete
    Starting --> Chat: accepted on wide screen or in call
    Starting --> Elsewhere: phone, or leave
    Elsewhere --> Elsewhere: accepted in background
```

Source: `web/new-agent.tsx`, `web/starting.ts`, `web/start-agent.ts`, `web/project-picker.tsx`, `web/repository-picker.tsx`, `web/sandbox-picker.tsx`, `web/sandbox-choice.ts`, `web/profile-picker.tsx`, `web/last-choice.ts`, `web/model-picker.tsx`, `web/just-sent.ts`, `web/message-box.tsx`, `web/draft.ts`, `web/drag-new.ts`, `web/hold-new.tsx`, `web/pull-to-talk.tsx`, `web/pull-motion.ts`, `web/spoken.ts`, `web/haptics.ts`, `web/hooks.ts`, `src/say.ts`, `src/control.ts`, `src/outcome.ts`, `test/offline.e2e.test.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Phone `+` or wide right pane | Address and width decide which view is visible. |
| The agent’s state | No agent exists yet | A created agent can start work before the list refresh. |
| Whose agent | Starting makes the owner’s agent | Project or workspace defaults can share it. |
| Kind of agent | Choose for me, project, repository or none; sandbox (Cloudflare, E2B, Sailbox) or paired runner | Sandbox/runner cannot be changed after starting; branch and network allowlists are not on this screen. |
| Keys held | Enter or modified Enter by pointer | Enter in project or profile naming submits only that dialog. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | No Stop for an unsubmitted task | Once listed, stop from the agent’s chat. |
| Another message | Edit the draft | A second New thread form can take another task; the old request cannot redirect it. |
| Go elsewhere | A single draft follows the owner | A late answer does not hijack another open chat. |
| Agent finishes, asks or fails | Other agents remain live | The new agent can finish before opening. |
| Another approval or question | No approval needed to type | An approval may surface in the list or Focus. |
| Another wake | Other agents can wake | The newly created agent has its own work. |
| Reload | The tab restores the draft | Retrying unchanged reuses the same request ID; phone outbox starts resume automatically. |
| Hide and return | Drafts save on hide | The Worker can accept while hidden. |
| Network loss | Last choices stay on the device | On a phone, the task waits in the list (“Waiting for a connection”) with its files and starts automatically once online, even after closing the app. A wide screen does the same. |
| Sign-in ends | Reopen after signing in | Check the list before changing a failed request. |
| Another device or member | A newer remote draft can arrive | Different tabs do not share a pending lock. |
| Target changes | A deleted project can be refused | Later project edits do not reconfigure a submitted agent. |
| Window or touch changes | A cancelled drag does not navigate | Widening the list can show New thread again. |

## Interactions with other systems

**Access and sharing.** The owner starts under their account. Project sharing applies to the new family.

**What is kept, and where.** The tab stores the draft immediately and syncs it to the Worker after 700 ms. It keeps the latest start fingerprint and ID while awaiting success. Last place and recent model choices are device-local.

**Parents and children.** This screen starts a head. Child agents are started by another agent.

**Archived agents.** Archived projects are not a separate picker category; an empty project remains selectable.

**Offline and reconnection.** Project, repository, runner, profile and sandbox settings reads can fail independently. A missing saved place after a successful refresh falls back to “No project”.

**Other devices and members.** An untouched box can adopt a newer remote draft. An independently submitted copy in another tab is not a same-tab retry.

**Notifications and unread.** Creating an agent is not itself a notification.

**Slack, the command line and Pi.** Other starting interfaces expose options the card omits (such as branch or domain allowlists); their agents still appear in this list.

**Phone and desktop.** A phone has the settings as chips above the message box, a wide screen as a card. The phone keyboard may open before the composer mounts. Wide screens keep the list available beside New thread.

**Keyboard and assistive technology.** The start heading announces changes politely. `Alt+Shift+Enter` in an owned chat with no project opens the explicit no-project form.

## Edge cases

Picking a place saves the device preference; arriving via a project URL does not overwrite the remembered default. A model remembered elsewhere can change what a reloaded draft uses. Persistent thinking applies to a single model’s supported set. A second attempt with changed settings can start a second agent if the first actually succeeded after a lost response.
