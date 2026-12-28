# Starting an agent

## Summary

The new-agent screen is where the owner gives a first message (the *task*) and the page turns it into an *agent*. It shows at three addresses: `/` on a wide page (beside the list, whenever no agent, Usage or Settings is open), `/new`, and `/new?project=<id or none>`. It has one heading ("What should it do?"), one line of explanation, sometimes a line naming secrets, and at the bottom a message box with three pickers under it: project, model, thinking level. Pressing Enter (or the send arrow) asks the Worker to make the agent; when the Worker has answered and the list has been read again, the page replaces the screen with the new agent's chat, where its first run is already in progress.

Every way to get here leads to the same screen with a different project preselected: the "+" (round and floating on a narrow page, in the list's bar on a wide one), dragging that "+" onto a group of the list, the small "+" beside a project's heading, ⌥Enter / Alt+Enter, ⌥⇧Enter / Alt+Shift+Enter from a chat, "New agent" and "New agent in *project*" in the *palette*, and simply having nothing open on a wide page.

Projects themselves (what a group is, moving, Settings) are in [chat/projects.md](../chat/projects.md). What can be written in the box (files, chips, drafts) is in [chat/composing.md](../chat/composing.md); this document covers only what differs here.

## The simple case

On a wide page the owner presses "+" in the list's bar. The right side shows "New agent" in the bar, "What should it do?", "It gets its own Linux machine and keeps working after you close this page.", and "Secrets: NPM_TOKEN". The cursor is in the box, whose placeholder is "Describe a task". Under the box: "No project ⌄", "Claude Opus 5.5 ⌄", "med ⌄".

The owner opens the first picker. A popup lists "No project" (ticked), each project with its repository in grey beside it ("weather-app  ada/weather-app"), each repository no project has yet with "Repository" in grey, and "New project…", under a field "Search projects and repositories". The owner picks "weather-app". The secrets line becomes "Secrets: NPM_TOKEN, SENTRY_TOKEN".

The owner types "Find out why the tiles flicker on zoom" and presses Enter. The text stays in the box; the box, the paperclip-like "+" ("Attach files") and the send arrow go grey. Nothing else changes for as long as the Worker takes (under a second locally; several seconds when it has to ask GitHub about the repository). Then the screen is replaced by the chat of an agent named "Find out why the tiles flicker on zoom": the task as the owner's bubble, "Working…" under it, the Stop button in an empty box. In the list a new row with the pulsing dot has appeared at the top of the "weather-app" group, and that group has moved to the top of the project groups.

When the run ends, the row's name changes once, to a 2-to-6-word title the *judge* wrote ("Tile flicker on zoom"), unless the owner renamed it meanwhile.

Next time the owner opens the screen, "weather-app", the model and the thinking level are already chosen.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> loading : the screen mounts (address /, /new or /new?project=)
    loading --> composing : models, projects and repositories have answered
    loading --> composing_blind : projects or repositories failed (treated as none, no notice)
    composing --> composing : type, attach, pick a project, model or level (each pick is remembered at once)
    composing --> naming : "New project…"
    naming --> composing : "Make it" with an empty box (project made and picked) / "Cancel" / Escape
    naming --> starting : "Make it" or Enter while the box has text (the agent starts in the place shown before)
    composing --> refused : Enter while models or the remembered project are still loading
    refused --> composing : type anything (the notice goes)
    composing --> starting : Enter / send arrow (request with a request id)
    composing_blind --> starting : Enter (starts in "No project")
    starting --> list_read : the Worker answers with the agent's id
    list_read --> chat : the list has been read (or failed to be); the address is replaced by /a/id
    starting --> failed : the request fails, times out after 30 s, or is refused
    failed --> starting : Enter again (same request id if text and files are unchanged)
    failed --> composing : edit the text (the next Enter has a new request id)
    chat --> [*]
```

### Starting (arriving on the screen)

What each way in does:

| Way in | Address | Project preselected |
| --- | --- | --- |
| Nothing open on a wide page; after "Archive" from a chat; after "Mark as unread"; an unknown address | `/` | the one picked last on this device, else "No project" |
| "+" in the list's bar (wide), the round "+" (narrow), ⌥Enter / Alt+Enter, palette "New agent" | `/new` | the same |
| "+" beside a project's heading ("New agent in weather-app"), dropping the dragged "+" on that group, palette "New agent in weather-app", ⌥⇧Enter / Alt+Shift+Enter in a chat whose agent is in that project | `/new?project=<id>` | that project |
| "+" beside "No project" ("New agent in no project"), dropping the "+" on that group | `/new?project=none` | "No project" |

On arrival the cursor is put in the box. On a narrow page the screen slides in from the right and has a back arrow; on a phone a hidden field takes the focus during the press so the keyboard is already up when the box appears (held for at most 2 seconds).

Three things load when the screen mounts, each once: the models (read by the page as a whole; retried every 5 seconds if it fails), the owner's projects, and the repositories their GitHub login can push to (most recently pushed first; archived ones left out). Until they have answered:

- No model or thinking picker shows at all. If the owner is signed in to no model provider, the screen says "You aren't signed in to a model provider yet. Sign in to one in Settings." (the last sentence is a link) and still shows a model picker with whatever the default is.
- The project picker shows "No project", or "…" when the device remembers a project (it knows it only by a hash, so it cannot name it yet) or the address names one.
- Pressing Enter in that state is refused with a red notice above the box: "The models are still loading. Try again in a moment." or "The projects are still loading. Try again in a moment." The text stays.

If the projects or repositories request fails, the page treats the answer as an empty list and says nothing: the picker shows "No project" and offers only "No project" and "New project…".

What is captured, and when:

- **The task** is whatever is in the box at the press. It is a *draft* under the fixed name "new" until then: kept in the tab at once, on the Worker after 0.7 s of rest, and offered on another device. There is one such draft for all three addresses, so text typed at `/new?project=A` is there again at `/new` and at `/`.
- **The project** is the one the picker shows at the press. A pick is remembered on the device at the moment it is made (not when an agent is started), as a hash of the project's id or the repository's name; picking "No project" forgets it. A project that came from the address (the "+" beside a group, a drop, ⌥⇧Enter) is used but not remembered.
- **The model and thinking level** are the ones the pickers show. A pick is remembered on the device at once as `provider/model level` (the only thing kept on the device in clear). If the remembered model is no longer offered, the Worker's default model is used; if the remembered level does not exist for the model, the nearest lower one.
- **The repository** is never picked on its own. It follows from the place: a project tied to a repository starts the agent in it; a bare repository from the list starts the agent in it and the Worker makes a project named after it; "No project" and a project without a repository start in an empty folder.

The secrets line names the secrets an agent in that repository will get ("Secrets: NPM_TOKEN, SENTRY_TOKEN"); with no repository, those every agent gets. It is absent when there are none or the read fails.

Source: `web/new-agent.tsx` (`NewAgent`, `lastChoice`, `rememberPlace`, `wasLast`, `askedPlace`, `SecretNames`), `web/project-picker.tsx` (`placesOf`, `ProjectPicker`), `web/hooks.ts` (`useRoute`, `go`, `newIn`, `useModels`), `web/main.tsx`, `web/keyboard.ts`, `web/draft.ts`, `web/device.ts`, `src/project.ts` (`listRepositories`). Seen in the preview at 1440×900 and 390×844.

### Ending at once

Several things end without an agent:

- **Enter with an empty box** does nothing; the send arrow is disabled. A box holding only an attached file is not empty (the file's name is its text) and does start an agent whose task is the file's name.
- **Enter while a file is still uploading** does nothing; the arrow is disabled.
- **Enter while loading** shows one of the two "still loading" notices (above).
- **Picking in a picker** changes the label and, for the project, the secrets line. No request is made beyond reading the secrets.
- **"New project…"** opens a dialog "New project" with a field "Its name", the words "A project groups agents, with or without a repository. You can share it, name it anew and give it a repository in Settings.", and "Make it" / "Cancel". With an empty box, "Make it" makes the project (1 to 60 characters; "There is a project *name* already." if taken, ignoring case), picks it and remembers it. With text in the box it also starts the agent; see "What looks wrong".
- **Typing in the picker's search** narrows the rows by label and repository. "New project…" is one of the rows, so any text that does not match "New project…" hides it: typing the name of the project one wants to make ends at "No project or repository matches." with nothing to press.
- **Back** (narrow), another row, Escape in a dialog: the screen goes; the draft stays for next time.

### Becoming a run

At the press the page makes a request id (a random key) and sends: the task, the ids of the attached files, the request id, the model, the thinking level, and either the project's id or the repository's name. From this instant the agent may exist whatever the page then shows.

What the Worker does before it answers, in order (each step can refuse and nothing is made):

1. If a project id was sent and it does not exist: "no such project".
2. If the place has a repository: asks GitHub about it (each request to GitHub is given up to 10 seconds). "Your GitHub login can't see a repository *owner/name*.", "GitHub answered *status* about *owner/name*.", or, with no GitHub login stored, "Your owner hasn't stored a GitHub login yet."
3. Checks the attached files exist ("no such file") and the thinking level ("unknown thinking level").
4. Registers the agent: name = the first 60 characters of the task, cut wherever that falls; project = the one sent, or the oldest project tied to the repository sent, or a new project named after the repository (its short name; `owner/name` if that is taken; then `owner/name 2`…); *shared* as the project says, else as the workspace's default says. **If an agent with this request id already exists it is returned as it is and nothing in the new request is used.**
5. Ties the files to the agent, delivers the task as its first message (which starts the run), and forgets the Worker's copy of the "new" draft.

While this is in flight the page shows no word for it. The box is read-only with the task still in it; "Attach files" and the send arrow are disabled; the three pickers stay live (changing them now changes nothing). There is no spinner, no "Starting…", no cancel. The page waits up to 30 seconds.

When the Worker answers, the page reads the list again (so the row exists before the chat opens), forgets the tab's copy of the draft, and replaces the address with `/a/<id>`. If reading the list fails the page goes to the chat all the same. Because the address is replaced, Back from the new chat goes to where the owner was before the new-agent screen (the list on a narrow page), never to the filled-in form.

> Technical note: the agent's run state is `running` from the moment its row is written, before the model has been asked anything. The sandbox for a repository starts cloning in the background at the same time; the agent's first command waits for it.

Source: `web/new-agent.tsx` (`send`), `web/message-box.tsx` (`submit`, the branch without `sendsAtOnce`), `web/api.ts` (`start`, `TIMEOUT_MS`), `src/index.ts` (`POST /agents`, `keepNew`), `src/control.ts` (`spawnAgent`, `#projectOfNew`, `openProject`), `src/agent-projects.ts` (`ofRepo`), `src/agent.ts` (`start`, `#takeProject`), `src/outcome.ts` (`automaticName`). In-flight state seen in the preview with `PREVIEW_SLOW_MS=2500` at 1440×900 ([picture](../pictures/start/starting-in-flight-no-sign-wide.png)); the Worker's replay of a request id seen in the offline Worker with `curl`.

### While the agent works

The owner is in the chat of a working agent, as for any run: [chat/sending.md](../chat/sending.md), [chat/transcript.md](../chat/transcript.md). Three things are particular to a first run:

- The row's name is the cut task ("Say hello in one short sentence and nothing else at all plea").
- For a repository, the first tool call may sit for a while: the clone and the repository's `.agents/setup` are running. The page has no sign for "the machine is being prepared"; it is "Working…" like anything else.
- The new-agent screen is gone. Its pickers' values (project, repository) are not shown anywhere in the wide chat; on a narrow page they are in the *bottom sheet* ("weather-app · ada/weather-app").

### When it ends

As for any run ([turn-model](../foundations/turn-model.md#the-end-of-a-run)). One thing belongs to the first run: when the judge returns, if the agent's name is still exactly the first 60 characters of its task, the name is replaced by the judge's title. A rename by hand before that sticks. If no judge could run, the cut task stays as the name for good (seen in the offline Worker, whose stand-in model writes no title).

If the request failed instead, the owner is still on the new-agent screen: the task is in the box, editable again, and a red *notice* above the box gives the reason as the Worker or the browser worded it ("Can't reach the server.", "no such project", "You're signed out."). The notice stays until the owner types. Pressing Enter again with the same text and files sends the same request id, so a first request that did arrive is not repeated; any change to the text or files makes a new id.

Source: `src/agent.ts` (`#judgeRun`, the `automaticName` comparison), `web/message-box.tsx` (`tried`), `web/hooks.ts` (`problemOf`, `useAction`). Failure and the reused id seen in the preview at 1440×900 with the server stopped ([picture](../pictures/start/start-failed-notice-wide.png)).

### Dragging the "+" onto a project

Both "+" buttons that start an agent can be dragged, with a mouse or a finger. After 8 px of movement the button becomes a round accent-coloured disc that follows the pointer, the cursor becomes a grabbing hand everywhere, and the group under the pointer (heading and all its rows) gets a grey fill and an accent outline, and its own small "+" shows. Near the top or bottom 56 px of the list the list scrolls by 10 px a frame, but only once the "+" has been away from both edges (it starts at one). Releasing over a project's group or "No project" opens `/new?project=…` for it; releasing anywhere else does nothing and the disc snaps back. Escape during the drag cancels it. A press without 8 px of movement is an ordinary press.

"Pinned", "Shared with you" and "Archived" are not places to drop. Nor is a project that has no unpinned, unarchived agent in the list, because it has no group.

```mermaid
stateDiagram-v2
    [*] --> resting
    resting --> pressed : pointer down on a "+" (primary button or first finger)
    pressed --> resting : pointer up within 8 px (a press, which opens /new)
    pressed --> dragging : moved 8 px
    dragging --> over_group : pointer over a project's group or "No project"
    over_group --> dragging : pointer leaves it
    over_group --> resting : release (opens /new?project= for that group)
    dragging --> resting : release elsewhere / Escape / the touch is cancelled (nothing opens)
    over_group --> resting : Escape / the touch is cancelled (nothing opens)
```

Source: `web/drag-new.ts`, `web/agent-list.tsx` (`Group`, `data-new`), `web/page.css` (`.drags`, `.group[data-drop]`). Seen at 390×844 in the preview by dispatching pointer events ([picture](../pictures/start/drag-plus-over-project-narrow.png)); Escape seen; edge scrolling read only.

### The first run of the product

With no agents the list says "No agents yet. Start one with +." under the search field, with no groups and no filters. On a wide page the new-agent screen is beside it with the cursor in the box, the picker at "No project" offering only "No project" and "New project…" (and any repositories, once a GitHub login is stored). On a narrow page the owner sees only the list and its round "+". With no model sign-in the screen adds the "You aren't signed in to a model provider yet." line. Nothing on the screen says what an agent is beyond "It gets its own Linux machine and keeps working after you close this page.", and nothing mentions that a GitHub login is what makes repositories appear.

Seen in the offline Worker at 1440×900 (no agents, no projects, no GitHub login). The narrow first run and the no-model line are read from `web/agent-list.tsx` and `web/new-agent.tsx`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Wide: the screen is the right-hand side whenever nothing else is open, so it is also the page's "empty" state; "+" is in the list's bar with the tooltip "New agent. Drag it onto a project to start one there."; the small "+" beside a heading shows only on hover or keyboard focus. Narrow: the screen exists only at `/new`, slides in, has "Back"; the "+" is a round floating button at the bottom right of the list with no tooltip; with touch the small "+" beside each heading always shows, and Enter adds a line (⌘/Ctrl+Enter or the arrow sends). | Narrow to wide at `/new`: the list appears beside it. Wide to narrow at `/`: the screen disappears and the list is the whole page; the draft is kept. |
| The agent's state | There is no agent yet. | Between the press and the answer there is an agent on the Worker (`running`) that the page does not show. |
| Whose agent | Always the owner's own. A member cannot start an agent in someone else's project; projects are each member's own. | No effect. |
| Kind of agent | Always started by the owner, always in a sandbox (the page cannot choose a runner, a branch, allowed domains, a profile or a name; the CLI can). In a project or none; in a repository only through the place. | No effect. |
| Keys held | Enter sends (pointer) or adds a line (touch); Shift+Enter adds a line; ⌘/Ctrl+Enter sends with touch. ⌥Enter / Alt+Enter opens `/new` from anywhere unless a dialog is open or the focused box has text in it (then the press is swallowed and nothing happens). ⌥⇧Enter / Alt+Shift+Enter opens `/new?project=` for the open agent's project, and does nothing in an agent that is in no project, on the new-agent screen, Usage or Settings. Escape closes a picker or the dialog and cancels a drag. | Enter during the request: ignored (the box is read-only). |

## Cancel and interrupt

| Event | Before it becomes a run (composing, or the request in flight) | While the agent works |
| --- | --- | --- |
| Stop | Composing: nothing to stop. In flight: there is no cancel; the box shows no Stop button. The only ways out are to wait or to leave, and leaving does not cancel (see row 3). | The chat's Stop works as for any run ([sending](../chat/sending.md)). The agent stays, named after its task, with nothing done. |
| Sending another message meanwhile | In flight: the box is read-only, so nothing can be sent from this screen. Pressing "+" again remounts the screen with the same text live in a fresh box while the first request is still out; a second press there is a second request with a new request id (it is held back by "The projects are still loading…" only until the lists have loaded again). | An ordinary *steer* from the chat. |
| Going elsewhere in the page | Composing: the draft is kept (tab at once, Worker after 0.7 s) and is there on return, at any of the three addresses. The picked project and model are already remembered. In flight: the request carries on. When it answers, **the page replaces whatever the owner has opened meanwhile with the new agent's chat** (seen: opened "Rain alerts" 0.4 s after Enter; five seconds later the address was the new agent's and the history entry for "Rain alerts" was gone). | Leaving the chat changes nothing; the row is in the list. |
| The agent finishes, asks or fails while the owner is in the middle of this | Composing: another agent ending changes only the list beside it (wide). In flight: the new agent cannot finish before the page has heard of it in practice; if it did, the chat would open on a finished run. | Ordinary end of run. |
| An approval or another agent's question arrives | A card appears above the list (wide) and may push rows down under a "+" being dragged; on a narrow page nothing shows on this screen. No effect on the draft or the request. | Ordinary. |
| The agent is woken by something else | Not applicable: nothing can wake an agent that does not exist. | Ordinary. |
| Reload | Composing: the text, uploaded files, project and model come back (tab and device). In flight: the page forgets it asked. If the request arrived, the agent is in the list, working, **and the same task is back in the box** (the tab's copy of the draft was not dropped); Enter now carries a new request id and makes a second agent. If it did not arrive, Enter starts the first. Nothing tells the two cases apart except finding the row in the list. | The chat reloads as any chat. |
| The page is hidden or closed and shown again | Composing: the draft is saved to the Worker when the page is hidden. Projects and repositories are not read again on return (they are read once per mount), so a project made elsewhere meanwhile is missing from the picker until the screen is left and reopened. In flight: the request continues in a background tab; if the browser killed the page, as reload. | Ordinary. |
| The network is lost, the server can't be reached, or the stream goes silent | Composing: typing works; the draft stays in the tab and is saved when the connection returns. A screen opened offline has no model pickers and an empty project list; Enter says "The models are still loading. Try again in a moment." although nothing is loading (models are retried every 5 s, projects never). In flight: "Can't reach the server." above the box at once if the connection is refused, or the browser's own timeout wording after 30 s; the text is kept and Enter retries with the same request id. A request that reached the Worker but whose answer was lost has made the agent; the retry returns it. | Ordinary (*cut off*). |
| The sign-in runs out | Composing: the list notices at its next read; the page does not reload itself while the cursor is in a field, which on this screen it always is, so the owner keeps typing into a signed-out page. Enter then fails with "You're signed out." and the text stays in the box and in the tab (the tab's unsaved drafts survive the sign-in; saved ones are forgotten and come back from the Worker). | Ordinary. |
| The same agent is open on a second device or tab, or another member prompts it | Two tabs on the new-agent screen share the one "new" draft: the other tab's text is adopted on opening the screen if this box has not been touched, last writer wins. Starting from one tab does not empty the other tab's box (its own copy stays until that tab reloads or leaves and returns), so the same task can be started twice, with different request ids. | Ordinary. |
| The target changes underneath | The chosen project is renamed elsewhere: the picker keeps the old name; the start works (it goes by id). The chosen project is removed elsewhere: Enter fails with "no such project" while the picker still names it; after a reload the picker silently says "No project" (seen in the offline Worker, [picture](../pictures/start/start-refused-no-such-project-wide.png)). The project's repository is changed elsewhere: the agent starts in the new one, while the secrets line still describes the old. The remembered model is withdrawn: the default is used with no notice. | Ordinary. |
| The window changes | Narrow to wide or back: see Variants; nothing is lost. The on-screen keyboard opening shrinks the page so the box and pickers stay above it. A touch cancelled during a drag of the "+" ends the drag with nothing opened. | Ordinary. |

After a failure the owner is on the new-agent screen with the task intact and a notice. After success there is no way back to the form as it was; the task is the first message of the agent.

## Interactions with other systems

**Access and sharing.** Only the signed-in person's own agents are made here. The new agent is shared as its project says, else as the workspace's default; nothing on the screen says which that will be. Choosing "Workspace can prompt" on a project in Settings therefore decides, without any reminder here, that every agent started in it can be prompted by the workspace.

**What is kept, and where.** The Worker: the agent, the project (also one made by "New project…" or by starting in a bare repository), uploaded files, and the "new" draft after 0.7 s. This tab: the "new" draft at once. This device, for good: the last model and level in clear (`last-choice`), and one hash for the last place (`last-project/<hash>`); never a name. The request id lives only in the box's memory and is lost on reload or on leaving the screen.

**Parents and children.** The screen makes root agents only. A child is started by an agent with `agent_start` and lands in its parent's project and sharing whatever repository it was given ([chat/projects.md](../chat/projects.md)).

**Archived agents.** No effect. A project all of whose agents are archived has no group, so no "+" and no drop target, but is still in the picker.

**Offline and reconnection.** No start is queued while offline; the press fails and must be repeated. The request id makes the repeat safe only if the text and files are unchanged and the page has not been reloaded.

**Other devices and members.** The draft follows the owner. The remembered project and model do not (per device). Another member never sees this screen's state.

**Notifications and unread.** The first run is *owed*, so it can be unread, need you and alert like any run the owner started. Starting an agent marks nothing as seen.

**Slack, the command line and Pi.** A first mention in Slack starts an agent with the default model, in no project and no repository, with the thread as its request id. `cloud-agents start` takes `--project`, `--repo owner/name[@branch]`, `--model`, `--name`, `--target`, `--cwd`, `--allow-domain`, `--no-internet`, `--network`, `--profile` and `--wait`: everything the page offers and seven things it does not (a name, a branch, a runner, a folder, the network, a profile, waiting). Pi opens an agent with no task; its first message names it.

**Phone and desktop.** Listed in Variants. The one that matters: on a wide page the form is always one click away and is what "nothing open" looks like; on a narrow page it is a separate screen behind a floating button.

**Keyboard and assistive technology.** The screen is a region "New agent"; the box is a textbox "Describe a task"; the pickers are comboboxes "Project", "Model", "Thinking level"; the popups are "Choose a project" with a field "Search projects and repositories". The two "+" icons on the screen (wide: "New agent" in the list's bar and "Attach files" in the box) have different names but the same glyph. Dragging the "+" has no keyboard form; the small "+" beside each heading ("New agent in *project*") and the palette are the keyboard's way to the same place. While the request is in flight nothing is announced.

## Edge cases

- **A long task is cut mid-word for the name** ("…and nothing else at all plea") and stays that way if the judge cannot run.
- **A task that is only a file** is named after the file.
- **A bare repository in the picker** ("ada/tools  Repository") disappears from it once any project is tied to that repository; from then on the project stands for it. Which repository a project starts in shows only as the grey note in the popup, not on the picker's own label, where a repository place shows its short name ("tools") exactly as a project of that name would.
- **Two projects tied to one repository** are both in the picker. An agent started from the CLI with only `--repo` goes to the older one.
- **The remembered place is one hash.** If the remembered project was deleted, the picker shows "…" while loading, then "No project", with no word about it, and the stale hash stays on the device until another pick.
- **`/new?project=<unknown id>`** behaves like `/new` (the last place); `/new?project=` (empty) likewise. No notice.
- **The address wins over the device, a pick wins over the address.** At `/new?project=A` the owner can pick B; B is remembered; A is still in the address, so a reload shows A again.
- **A project made in the dialog is made even if the owner then leaves.** There is no undo; it has to be removed in Settings.
- **A model picked here applies to the first run only as a start.** It can be changed in the chat.
- **The Worker's default model is used when the page sends none**; the page always sends one.
- **A start refused by GitHub leaves no trace** (no agent, no project). A start in a bare repository that GitHub accepts makes the project even if cloning later fails; the agent is then told "cloning … failed, so you have only the secrets every agent gets".

## Open questions and verification

Seen in the preview (`node scripts/preview-page.mjs`, invented agents) at 1440×900: the screen at `/`, the picker and its search, the secrets line changing with the project, the remembered project and model in the device's storage (`last-project/<hash>`, `last-choice`), the draft surviving a reload, the "New project" dialog, the in-flight state with a slow server, being pulled to the new chat after leaving, the failure notice, the reuse of the request id after a failure with the project and model changed, ⌥Enter and ⌥⇧Enter, the palette's "New agent in …" rows. At 390×844: the floating "+", the slide to `/new`, focus in the box, Back, the drag onto "weather-app", Escape, the small "+" beside "Australia 2026", the start and the history after it, `/new?project=none`, an unknown id and an empty one.

Seen in the offline Worker (`npm run dev:offline`) at 1440×900: the first run with no agents; a project with no agents in the picker and not in the list; "Make it" starting an agent; "no such project" after the project was removed with `curl`; and with `curl` alone: a replayed request id returning the first agent although the project and model differed, "There is a project trip already.", "Your owner hasn't stored a GitHub login yet.".

Read only: everything about a real repository (GitHub's answers, the project made for a bare repository, cloning), files attached to a first message, the judge's title replacing the name, touch behaviour (Enter adding a line, the keyboard hold, the always-visible small "+"), edge scrolling during a drag, sign-out, a second tab.

Could not see: a real phone; the Pi plugin; anything behind Cloudflare Access.

A preview artefact to know about: the preview's Worker does not forget the "new" draft on start, so after starting an agent there the old task can reappear in the box when the screen is opened again. The real Worker forgets it (`control.dropDraft("new")`).

`main` was looked at once (two commits after `503c472`); none of the files this document names had changed.

What looks wrong (each is in [raw/start.md](../raw/start.md)):

- "Make it" in the "New project" dialog, or Enter in its name field, also starts the agent when the box has text, in the place shown before the dialog, and leaves the new project empty. Seen in both servers ([before](../pictures/start/new-project-dialog-before-make-it-wide.png), [after](../pictures/start/new-project-make-it-started-the-agent-wide.png)).
- A retry reuses the request id although the project or model was changed, and the Worker then returns the first agent as first asked.
- Leaving during the request does not cancel it and the page pulls the owner into the new chat from wherever they went.
- The request in flight has no sign at all, and no cancel.
- After a reload mid-request the task is back in the box beside an agent already started with it.
- A failed read of projects or repositories is shown as "No project" with no notice; an unreachable server is reported as "still loading".
- Searching in the picker hides "New project…" ([picture](../pictures/start/picker-search-hides-new-project-wide.png)).
- A project with no agent in the list cannot be reached by "+" beside a group, by drop, or by the palette.
- ⌥⇧Enter does nothing for an agent in no project, although "New agent in no project" exists as a button.
- ⌥Enter with text in the box is swallowed silently.
- The wide page has no "nothing open" state: every return to `/` puts the cursor in the task box.
- Raw API wording reaches the owner ("no such project", "Your owner hasn't stored a GitHub login yet.").
- The page offers no name, branch or runner at start; the CLI does.
- The same glyph "+" starts an agent (list bar), attaches a file (box) and starts an agent in a project (beside a heading).

Verified against tmustier/cloud-agents commit `503c472`
