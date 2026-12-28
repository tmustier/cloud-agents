# Raw findings: starting an agent, and projects

From drafting [start/new-agent.md](../start/new-agent.md) and [chat/projects.md](../chat/projects.md). "Seen (preview)" means `node scripts/preview-page.mjs` with invented agents, driven with `agent-browser` at 1440×900 or 390×844 as stated; some runs used `PREVIEW_SLOW_MS=2500` or `3000`, and "server stopped" means the preview process was killed. "Seen (offline)" means `npm run dev:offline` (the real Worker, stand-in model, one member, no GitHub login), in the page at 1440×900 or with `curl -H 'authorization: Bearer offline'`. Pointer and touch drags were made by dispatching `PointerEvent`s with `agent-browser eval`; no real touch device, so `pointer: coarse` and `hover: none` behaviour is read only. Pictures are in [pictures/start/](../pictures/start/).

Two preview artefacts that are not product bugs: the preview does not forget the "new" draft when an agent is started (so the old task can come back in the box), and it has two agents with the id `trip`.

`main` was looked at once (two commits after `503c472`); none of the files named here had changed.

## Triage candidates

### ST1. "Make it" in the "New project" dialog also starts the agent
- **Where the owner meets it:** the new-agent screen, having written a task and then chosen "New project…" in the project picker.
- **What happens / expected:** pressing "Make it" (or Enter in "Its name") makes the project **and** at the same instant starts the agent with the task in the box, in the place the picker showed before the dialog. The page jumps to the new agent's chat. The new project is left empty and becomes the remembered place. Even a refused name (taken) starts the agent. Expected: the project is made and picked; nothing starts until Enter in the box.
- **Reproduce (seen):** `/new`, type a task, picker → "New project…", type "Map bugs", "Make it". Result: address is `/a/<id>`, the agent is in the previously shown project ("weather-app" in the preview, "No project" in the offline Worker), `GET /projects` lists "Map bugs" / "Errands" with 0 agents. With the taken name "Website" the agent started and no project was made. [before](../pictures/start/new-project-dialog-before-make-it-wide.png), [after](../pictures/start/new-project-make-it-started-the-agent-wide.png).
- **Why:** `web/new-agent.tsx` passes `<ProjectPicker>` as the `footer` of `MessageBox`; `web/project-picker.tsx` `NewProject` renders a `<dialog><form onSubmit>` there, so it is inside `Composer.Panel`. `@earendil-works/elanor-react` `composer/composer.js` `ComposerPanel` puts `onSubmit: (event) => { if (!meta.takesSubmit()) return; event.preventDefault(); meta.actions.submit(event.nativeEvent) }` on its `div`; the dialog form's submit event bubbles to it. With an empty box `submit()` in `web/message-box.tsx` returns early, which is why it goes unnoticed.
- **Severity:** high (one action doing two things; an agent started in the wrong place without the owner asking). **Kind:** fix. **Status:** seen (preview 1440×900, three times; offline 1440×900, once).

### ST2. A retry after a failed start keeps the request id although the project or model was changed
- **Where:** the new-agent screen after a failure notice.
- **What happens / expected:** the owner sees "Can't reach the server." (or waits 30 s for a timeout), changes the project or the model, and presses Enter with the same text. The page sends the same `requestId`. If the first request had reached the Worker, the Worker returns the agent it already made, in the first project, on the first model, and the page opens it as if it were what was just asked for. Expected: what was confirmed at the second press is what is made, or the owner is told an agent already exists.
- **Reproduce:** page side seen (preview, server stopped, fetch recorded): three presses gave `8020d8b7… p-trip claude-opus-5-5`, then `8020d8b7… p-site claude-haiku-5-5` (same id, both changed), then a new id only after the text was edited. Worker side seen (offline, `curl`): `POST /agents` twice with `requestId: "req-1"`, the second with another project and model, returned the same agent id with the first project and `anthropic/claude-opus-5-5`, HTTP 200.
- **Why:** `web/message-box.tsx` `submit`: `said = JSON.stringify({ text, files })`; the key is reused when `tried.current.said === said`. The project, repository, model and thinking level are added later in `web/new-agent.tsx` `send` and are not part of `said`. `src/control.ts` `spawnAgent` returns the existing row for `(owner, request_id)` before reading anything else.
- **Severity:** high (silently different from what was confirmed). **Kind:** fix. **Status:** seen in two halves (preview 1440×900; offline with `curl`); the two together in the page not seen, because the preview does not deduplicate and a lost answer could not be staged in the offline Worker.

### ST3. Leaving during a start does not cancel it, and the page pulls the owner into the new chat
- **Where:** new-agent screen, any width, when the Worker is slow (a repository start asks GitHub several times, each with a 10 s limit).
- **What happens / expected:** after Enter the owner opens another agent. Seconds later the address is replaced by the new agent's chat, and the history entry for the agent they had opened is gone. Expected: either the start is cancelled by leaving, or it completes in the background and the owner stays where they are.
- **Reproduce (seen):** preview with `PREVIEW_SLOW_MS=2500`, `/new`, type, Enter, click "Rain alerts" 0.4 s later: address `/a/asks`; six seconds later `/a/9a244bfc…`, title "List the hostels in Airlie Beach".
- **Why:** `web/new-agent.tsx` `send` ends with `await onStarted(); go(\`/a/${id}\`, true)` in a closure that outlives the screen; nothing checks that the screen is still mounted or that the address is still the form's. `replace = true` overwrites whatever entry is current.
- **Severity:** high (an action the owner has left changes what they are looking at; a history entry is lost). **Kind:** fix. **Status:** seen (preview 1440×900).

### ST4. A start in flight shows nothing and cannot be cancelled
- **Where:** new-agent screen between Enter and the chat.
- **What happens / expected:** the task stays in the box, the box turns read-only, "Attach files" and the send arrow go grey. No word, spinner or Stop. The three pickers stay live and changing them does nothing. This lasts up to 30 s. Expected: a visible "starting" state, and a way out. (The chat's own send shows "Sending…"; this screen uses the other branch of the same box.)
- **Reproduce (seen):** preview with `PREVIEW_SLOW_MS=2500`; [picture](../pictures/start/starting-in-flight-no-sign-wide.png).
- **Why:** `web/message-box.tsx`: without `sendsAtOnce` the box only sets `readOnly={pending}` and disables `Composer.Submit`; `onStop` is not passed by `web/new-agent.tsx`. The footer (pickers) is not told about `pending`.
- **Severity:** medium. **Kind:** fix for the sign; product call for cancel. **Status:** seen (preview 1440×900).

### ST5. After a reload during a start, the task is back in the box beside the agent it already started
- **Where:** new-agent screen; also a second tab that had the same draft.
- **What happens / expected:** reload while the request is out. If it arrived, the list has the new agent and the box still holds the task; Enter makes a second agent (new request id). Expected: the box is empty once the agent exists, or the retry is recognised.
- **Reproduce:** read only. Reasoning: the tab's draft (`sessionStorage` `draft/new`) is dropped only in the success path (`dropDraft` in `submit`); the Worker deletes its copy (`control.dropDraft("new")`) and then answers `at: 0` for it, which `newerDraft` treats as "not newer", so the tab's copy stays; `tried` (the request id) is a `useRef` and does not survive a reload. Same for another tab: `web/draft.ts` `newerDraft` only adopts a draft with a later `at`.
- **Why:** `web/message-box.tsx` (`tried`, `dropDraft`), `web/draft.ts` (`newerDraft`), `src/index.ts` (`GET /drafts/:key` answers `at: 0` when none), `src/control.ts` (`dropDraft`).
- **Severity:** medium (a duplicate agent is one keypress away; costs money, loses nothing). **Kind:** fix. **Status:** read only.

### ST6. Pressing "+" during a start gives a live box with the same task
- **Where:** wide page, new-agent screen at `/`, slow start.
- **What happens / expected:** pressing the list's "+" while the request is out changes the address to `/new`; the screen remounts with the task editable and the send arrow enabled while the first request is still in flight. A press there is a second start with a new id once the project list has loaded again. Expected: the same in-flight state.
- **Reproduce:** seen (preview, `PREVIEW_SLOW_MS=3000`, 1440×900): after Enter then "+", the snapshot showed `textbox "Describe a task": Find a second campsite near Noosa`, `button "Send"` enabled, address `/new`; the first request then completed and opened its chat. A second press was tried twice and sent nothing; reading the code, it was refused by "The projects are still loading…" because the remounted screen was reading the lists again and the device remembered a project. The duplicate itself was not produced.
- **Why:** `web/main.tsx` keys `NewAgent` by `` `${route.fresh} ${route.project ?? ""}` ``, so `/` → `/new` is a new component with a new `MessageBox` (`pending` and `tried` are per instance) reading the same stored draft.
- **Severity:** medium. **Kind:** fix. **Status:** partly seen.

### ST7. A failed read of projects or repositories looks like "No project"; an unreachable server looks like "still loading"
- **Where:** new-agent screen opened with a bad connection or with GitHub failing.
- **What happens / expected:** if `GET /projects` or `GET /repositories` fails, the picker shows "No project" and offers only "No project" and "New project…", with no notice and no retry; an agent started then lands in no project although the device remembered one. If the models cannot be read, no model picker shows and Enter says "The models are still loading. Try again in a moment." however long the server has been unreachable. Expected: a notice that the lists could not be read, and the remembered project not silently dropped.
- **Reproduce:** the models half seen (preview, server stopped before the screen loaded, 1440×900): no pickers for model, notice "The models are still loading. Try again in a moment." under two "Can't reach the server." notices in the list. The projects half read only.
- **Why:** `web/new-agent.tsx`: `api.repositories().then(…, () => setRepositories([]))`, `api.projects().then(setProjects, () => setProjects([]))`, read once per mount; `isFinding` is false once both are arrays; `place` falls through to `NOWHERE`. `send` throws the "still loading" text whenever `choice === undefined`.
- **Severity:** medium (an agent lands somewhere other than shown last time, with its project's sharing and repository lost). **Kind:** fix. **Status:** half seen, half read.

### ST8. Searching in the project picker hides "New project…"
- **Where:** new-agent screen, project picker.
- **What happens / expected:** typing a name that matches nothing shows "No project or repository matches." and no way to make it; "New project…" is filtered like any row. Expected: the way to make a project survives the search (the natural thing to type is the name one wants).
- **Reproduce (seen):** preview 1440×900, picker open, type "trip": [picture](../pictures/start/picker-search-hides-new-project-wide.png).
- **Why:** `web/project-picker.tsx`: `NEW` is one of `rows` given to `SearchableDropdown.Root items`, filtered by `itemToStringLabel`.
- **Severity:** medium (a dead end in the middle of a common path). **Kind:** fix. **Status:** seen.

### ST9. A project with no agent in the list cannot be reached from the list
- **Where:** the list, the palette.
- **What happens / expected:** a project just made (or whose families are all pinned or archived) has no group: no heading, no "+", not a drop target for the dragged "+", no "New agent in …" in the palette. It exists only in the picker, the move dialog and Settings. ST1 makes such projects by accident. Expected: a made project is visible where projects are shown.
- **Reproduce (seen):** offline 1440×900: projects "Trip" (1 agent), "Notes" (0), "Errands" (0); the list shows only "Trip"; the picker shows all three.
- **Why:** `clients/pi-roam/agent-groups.ts` `groupsOf` builds groups from agents only; `web/palette.tsx` `newInEach` likewise; the list never reads `/projects`.
- **Severity:** medium. **Kind:** product call. **Status:** seen.

### ST10. Moving an agent resets its sharing, and can widen it, on one short sentence
- **Where:** "Put in a project" / "Move to another project".
- **What happens / expected:** a move sets the whole family's sharing to the destination's rule (the project's, else the workspace's default), replacing a sharing the owner had set by hand on that agent. Moving into a project the workspace can prompt gives every member the right to prompt it "as you, at your cost"; the dialog says only "The workspace will be able to prompt it there.", without the warning that Settings and the share dialog show for the same grant. Moving out of a private project into "No project" in a workspace whose default is shared publishes it. Expected: at least the same warning as elsewhere for the same consequence; arguably filing and sharing should not be one action.
- **Reproduce:** the sentence seen (preview 1440×900, "The workspace will be able to read it there."). The reset itself read only (the preview does not model it; the offline Worker has one member).
- **Why:** `src/control.ts` `moveAgent`: `const sharing = project?.sharing ?? workspaceSharing; … this.shareAgentTree(owner, top.id, sharing)`. `web/project-move.tsx` `THERE`. `docs/workspace/README.md` records the reason ("Leaving its sharing alone would keep an agent visible … after it was moved out").
- **Severity:** medium (works as designed; one action doing two things, one of them about access). **Kind:** product call. **Status:** read only, sentence seen.

### ST11. The move dialog says "It will be private there." before anything is chosen
- **Where:** "Put in a project" on an agent in no project, in a workspace with another member.
- **What happens / expected:** the dialog opens with "No project" selected, "Move" disabled, and the line "The agents it started move with it. It will be private there." Expected: no sentence about the destination until one is chosen.
- **Reproduce (seen):** preview 1440×900, "Trains to Lisbon" → ⋯ → "Put in a project": [picture](../pictures/start/move-dialog-says-private-before-any-choice-wide.png).
- **Why:** `web/project-move.tsx`: `chosen` starts as `current ?? "none"`, and the sentence shows when `chosen !== current`; for an agent in no project `"none" !== undefined` is true. The button's check uses `chosen === (current ?? NONE)` and is right.
- **Severity:** low. **Kind:** fix. **Status:** seen.

### ST12. On a wide page the chat never says which project or repository its agent is in
- **Where:** any chat at 860 px and over.
- **What happens / expected:** the project and repository show only in the narrow page's bottom sheet ("weather-app · ada/weather-app"). On a wide page the only sign is the list's group heading, and a pinned agent (under "Pinned") shows its project nowhere; the repository shows nowhere at all. Expected: the same facts at both widths.
- **Reproduce (seen):** preview: narrow sheet at 390×844 has the line; the wide chat at 1440×900 has no such text (also `web/chat.tsx`: the line is inside `{narrow && <Drawer…>}`).
- **Why:** `web/chat.tsx` lines around the `Drawer.Title`.
- **Severity:** medium (phone and desktop differ for no reason; "where is this agent working?" has no answer on desktop). **Kind:** fix. **Status:** seen.

### ST13. Removing a project asks "Remove?" without saying what it does to how many agents, and cannot be undone
- **Where:** Settings, Projects.
- **What happens / expected:** "Remove" → "Remove?" / "Keep". On "Remove?" every agent in it goes to "No project" (keeping whatever sharing the project gave it, now with nothing to explain it), the group disappears from the list, and the device's remembered place and fold for it point at nothing. Re-making a project of the same name does not bring the agents back. The explanation is one grey line at the foot of the section. Expected: the confirmation names the consequence; a product call on undo.
- **Reproduce (seen):** preview 1440×900: removed "Australia 2026"; its agent appeared under "No project" a few seconds later (the list is not refreshed by Settings; it waits for its 5 s read).
- **Why:** `web/settings-part.tsx` `Act` (`isRisky` only appends "?"), `src/agent-projects.ts` `remove`, `web/settings-projects.tsx` (`refresh` is the part's own, not the list's).
- **Severity:** medium. **Kind:** product call. **Status:** seen.

### ST14. A project's repository and its agents' repositories are different things shown as one
- **Where:** the picker's grey note, Settings' row, the narrow sheet.
- **What happens / expected:** a project's repository is only "where new agents in it start". Agents keep the repository they started in. After the project's repository is changed, or an agent is moved in, the sheet prints "*project name* · *the agent's own repository*" (or the project alone), and Settings prints "*the project's repository* · *N* agents" over agents that are in other repositories or none. Two projects can be tied to one repository. Secrets follow the agent's repository, not the project. Expected: one of the two models, said plainly.
- **Reproduce:** read only (`web/chat.tsx` sheet line; `src/control.ts` `changeProject` updates only the project row; `test/agent-projects.test.ts`). The preview's agent "Trains to Lisbon" moved into "website" kept no repository (seen in `GET /agents`).
- **Why:** as above; `docs/workspace/README.md` "Projects".
- **Severity:** medium. **Kind:** product call. **Status:** read only.

### ST15. ⌥⇧Enter does nothing in an agent that is in no project; ⌥Enter is swallowed when the box has text
- **Where:** a chat, wide page with a keyboard.
- **What happens / expected:** "New agent in *project*" (⌥⇧Enter / Alt+Shift+Enter) is offered only when the open agent is in a project, although the list has a "New agent in no project" button for the same idea. ⌥Enter / Alt+Enter with anything typed in the message box does nothing and shows nothing (the key is consumed). Expected: the first to open `/new?project=none`; the second a product call (it protects the draft, but silently).
- **Reproduce (seen):** preview 1440×900: Alt+Shift+Enter in "Rain alerts" → `/new?project=p-app`; in "Trains to Lisbon" (no project) → stayed at `/a/trip`; Alt+Enter with "hello" in the box → stayed, text unchanged.
- **Why:** `web/chat.tsx` offers `new-here` only when `project !== undefined`; `web/palette.tsx` `toRun` returns `nothing` when `!mayAct(focus)`.
- **Severity:** low. **Kind:** fix / product call. **Status:** seen.

### ST16. Raw or misaddressed error text reaches the owner
- **Where:** the notice above the box on the new-agent screen; the Settings project form.
- **What happens / expected:** "no such project" (lower case, no full stop, while the picker still shows the project's name); "Your owner hasn't stored a GitHub login yet." (written for an agent, shown to the owner); after 30 s the browser's own timeout wording instead of "Can't reach the server."; "The preview has no answer…"-style 404 bodies aside. Expected: the page's own sentences.
- **Reproduce:** "no such project" seen (offline 1440×900, project removed with `curl` while chosen: [picture](../pictures/start/start-refused-no-such-project-wide.png)); the GitHub sentence seen with `curl` (offline, `POST /projects` with a repository, and `POST /agents` with one); the timeout wording read only.
- **Why:** `web/api.ts` `call` shows the body's `error` as is; `problemOf` maps only `TypeError` to "Can't reach the server.", and `AbortSignal.timeout` rejects with a `TimeoutError`; `src/control.ts` `openProject` ("Your owner hasn't…"); `src/index.ts` (`no such project`).
- **Severity:** low. **Kind:** fix. **Status:** seen, except the timeout.

### ST17. The automatic name is the first 60 characters cut anywhere, and is permanent when the judge cannot run
- **Where:** the list and the chat's title from the first second of a new agent.
- **What happens / expected:** "Say hello in one short sentence and nothing else at all plea". Replaced by the judge's title after the first run only if the name is still exactly that cut; with no small model signed in it stays. Expected: a cut at a word, or an ellipsis.
- **Reproduce (seen):** offline (stand-in model writes no title): the name above, after the run ended.
- **Why:** `src/outcome.ts` `automaticName` (`task.slice(0, 60)`), `src/agent.ts` `#judgeRun` (`named.name === automaticName(named.task)`).
- **Severity:** low. **Kind:** fix. **Status:** seen.

### ST18. The wide page has no "nothing open" state
- **Where:** wide page at `/`: on arrival, after "Archive" from a chat, after "Mark as unread".
- **What happens / expected:** the right side is always the new-agent form with the cursor in its box, so finishing with one agent always lands in "start another", and typing anywhere types a task. The narrow page lands on the list. Expected: a product call; noted because the two widths answer "what do I see when I am done with this agent?" differently.
- **Reproduce (seen):** preview 1440×900 at `/`.
- **Why:** `web/main.tsx` (the last branch renders `NewAgent` for every address that is not a chat, Usage or Settings), `web/new-agent.tsx` (`focused`).
- **Severity:** low. **Kind:** product call. **Status:** seen.

### ST19. The page cannot give a new agent a name, a branch, a runner or network limits; the CLI can
- **Where:** new-agent screen compared with `cloud-agents start`.
- **What happens / expected:** the page sends task, files, model, thinking, and a project or a repository. `--name`, `owner/name@branch`, `--target runner:<id>`, `--cwd`, `--allow-domain`, `--no-internet`, `--network`, `--profile`, `--wait` exist only in the CLI; an agent on a runner can therefore never be started from the page. Expected: a product call.
- **Why:** `web/api.ts` `start`; `src/index.ts` `POST /agents`; `cli/cloud-agents.ts` usage text.
- **Severity:** medium (an inconsistency between interfaces). **Kind:** product call. **Status:** read only.

### ST20. Three "+" glyphs with three meanings, two of them side by side
- **Where:** wide page at `/`: "+" in the list's bar ("New agent"), "+" in the message box ("Attach files"), "+" beside each group heading on hover ("New agent in …"). Narrow: the round "+" floats over the last visible row's text.
- **What happens / expected:** the same sign starts an agent and attaches a file on one screen. Expected: distinct signs.
- **Reproduce (seen):** preview 1440×900 and 390×844 (any screenshot of `/`).
- **Severity:** low. **Kind:** product call. **Status:** seen.

### ST21. Labels and counts for projects disagree
- **Where:** menu, dialog, Settings, list, CLI.
- **What happens:** one action is "Put in a project", "Move to another project", "Move to a project" (dialog title), "Move" (button), `mv` (CLI). A project is made by "New project…" (picker), "New project" (move dialog, Settings), "Make it", "Make the project", "Move". Removing is "Remove" (page) and `rm` (CLI) while the glossary's objects table says "deleted". "The agents in it" is three numbers: Settings' "*N* agents" (roots, unarchived, pinned included), the folded group's count (families in the group, pinned excluded), and the set a sharing change reaches (every agent in it, children and archived included) described with the first number. The prompt warning says "this thread", a word from Amp that the page uses nowhere else, and "the agent" about a whole project.
- **Why:** `web/chat.tsx`, `web/project-move.tsx`, `web/project-picker.tsx`, `web/settings-projects.tsx`, `web/workspace.ts` (`PROMPT_WARNING`), `src/agent-projects.ts` (`all`, `agents`).
- **Severity:** low. **Kind:** fix (copy) / product call. **Status:** seen for the labels; counts read.

### ST22. A member reading a shared agent is shown its owner's project name
- **Where:** a member's narrow bottom sheet on someone else's agent; their palette search.
- **What happens / expected:** projects are "each member's own", yet the shared agent's record keeps `project: { id, name }`, so the sheet prints "*project* · *repository*" and search matches the project's name. Expected: a product call (harmless or a leak of a private label, depending on intent).
- **Why:** `src/sharing.ts` `forMember` removes unread, needs-you, replies, pinned, seen, asked and portals, not `project`; `web/chat.tsx` sheet line; `clients/pi-roam/agent-groups.ts` `matching`.
- **Severity:** low. **Kind:** product call. **Status:** read only.

### ST23. The list shows "Can't reach the server." twice
- **Where:** the list, when the page is loaded while the server cannot be reached.
- **What happens:** one notice where the approval cards would be (above the search field) and the same sentence again under the filters. Outside this cluster (belongs to `list/list.md`); recorded because it was seen while staging a failed start (preview stopped before the page loaded, 1440×900). No picture was kept; with the server stopped after the page had loaded there is one notice, as in [the failure picture](../pictures/start/start-failed-notice-wide.png).
- **Why (inference):** `ApprovalCards` shows the approvals read's own problem and the list shows `problem ?? swipes.problem`.
- **Severity:** low. **Kind:** fix. **Status:** seen.

## State machines

### New agent (expands P21 in state-machines.md) ★
- **Where:** `web/new-agent.tsx` (`picked`, `repositories`, `projects`, `picks`, `hasLast`, `isFinding`, `place`, `choice`), `web/message-box.tsx` without `sendsAtOnce` (`message`, `pending`, `problem`, `failed`, `tried` ref, `isTouched` ref, `ways`), `web/project-picker.tsx` (`isNaming`), `web/draft.ts` (the "new" draft: `flying`, `held`, `saving`, `sessionStorage`), `localStorage` (`last-choice`, `last-project/<hash>`), `web/main.tsx` (the component's `key`), and on the Worker `agents.request_id`.
- **States:** loading (models, projects, repositories each unknown or known; projects and repositories also "failed, shown as empty"); composing; naming a project; refused ("still loading"); starting (request out); list being read; chat; failed.
- **Moves on:** the three reads returning; a pick; Enter; the Worker's answer; the list's read; an error; any keystroke (clears the notice); the address changing between `/`, `/new` and `/new?project=` (remounts everything but the stored draft).
- **Combinations nobody chose:** starting × naming (ST1: the dialog's submit starts the agent). Starting × the screen unmounted (ST3: the closure still navigates). Starting × remounted (ST6: a second live box over the same draft). Failed × project or model changed × same text (ST2: old request id with new choices). Loading-failed × remembered project (ST7: silently "No project"). Started × reload (ST5: agent exists, draft still in the tab, request id forgotten). The pickers are live in "starting" although their values were already sent.
- **The request id** is the only link between a press and an agent, and it is keyed on text and files only, lives in a ref, and is compared on the Worker before anything else is read.

### The place of a new agent (where "project" comes from)
- **Where:** `web/new-agent.tsx` (`place = picks ?? named ?? last ?? NOWHERE`), `web/project-picker.tsx` (`Place`: `none` | `project` | `repository`), `web/hooks.ts` (`route.project`), `localStorage`.
- **States:** from a pick in this mount; from the address (`?project=<id>` or `none`); from the device's hash (matched against each project's id, or its repository, or an older `last-repository/` key); none. Crossed with "lists loaded or not" (shown as "…" while a hash or an address is waiting to be named).
- **Smells:** four sources with a fixed precedence that the screen does not show; an address naming an unknown project falls through silently to the device's; a pick is remembered at the pick, not at a start, while a project from the address is never remembered; "No project" is remembered as the absence of a key, so it cannot be told from "never picked"; the address still names the old project after a pick.

### The dragged "+"
- **Where:** `web/drag-new.ts` (`isDragging`, `hasLeftEdges`, `over`, `frame`, `hasDragged` ref; `data-dragging`, `data-dragging-new`, `data-drop` attributes), `web/agent-list.tsx` (`data-new` on each project group).
- **States:** resting; pressed (under 8 px); dragging over nothing; dragging over a group; edge-scrolling (only after having left both edges); the click after a drop being swallowed (one tick).
- **Moves on:** pointer down, move, up, cancel; Escape; animation frames.
- **Smells:** the drop target is found by `elementsFromPoint` on every move and marked by writing attributes on DOM nodes outside React; a list re-render during a drag (the 5 s read) replaces group nodes and can drop the mark until the next move; groups without `data-new` (Pinned, Shared with you, Archived) and projects without a group swallow a drop with no sign that it was not a target.

### A project (as stored)
- **Where:** `src/agent-projects.ts` (`projects` table: id, name unique ignoring case, repo, sharing, created_at), `agents.project`.
- **States of a project:** exists with or without a repository × with or without a sharing; removed. Made by hand or by the Worker for a repository (`ofRepo`), which is not recorded: an automatic project is indistinguishable from a made one.
- **States of an agent's membership:** in none; in a project; and, derived, "in a project but shown elsewhere" (pinned, archived, shared-with-you for a member).
- **Moves on:** start (parent's place, named project, repository's oldest project, or none), move (the whole family from the top; sharing reset), project removed (to none; sharing kept), rename (no state change), repository changed (no change to agents).
- **Smells:** sharing is changed by three membership events and not by a fourth (removal), so an agent's sharing cannot be derived from where it is; "the family is in one place" is kept by every interface but not by the table; the list derives groups from agents, so the set of projects in the list and the set in the table differ whenever a project is empty.

### The move dialog and the Settings project form
- **Where:** `web/project-move.tsx` (`chosen`, `name`, `action`, `projects` via `useRead`), `web/settings-projects.tsx` (`open`: undefined | project id | "/new"; per form `name`, `repo`, `sharing`, `repositories`, `action`), `web/settings-part.tsx` `Act` (`isAsking`).
- **States:** dialog: loading, choosing, naming a new one, moving, failed. Form: closed, open for one project or for a new one (one at a time), saving, failed. Remove: idle, asking, removing, failed.
- **Smells:** `chosen` starts as `"none"` while `current` is `undefined`, two spellings of the same place (ST11); the form's fields are copied from the project when it opens and are not refreshed when the part is read again on return; "New project" in the dialog is two requests (make, then move) with no undo of the first if the second fails, leaving an empty project.

## Corrections

- **foundations/objects.md, Lifetimes, "Project … Ends: deleted in Settings".** The page's word is "Remove" ("Remove?" / "Keep"), the CLI's `rm`; "delete" appears nowhere in the interface. Also "Begins: made in Settings or in the new-agent screen" leaves out two: the move dialog ("New project") and the Worker making one by itself when an agent starts in a repository no project has.
- **foundations/objects.md, Lifetimes, "a project tied to a repository is where agents started in that repository land by default".** More exactly: the *oldest* project tied to it, and only for agents started with a repository and no project (CLI `--repo`, or a bare repository in the page's picker, which the picker offers only while no project has it). Slack-started agents never land in a project.
- **glossary.md, "Project … The list makes one group per project, plus 'No project'".** Only per project that has an unpinned, unarchived family of the owner's; an empty project has no group, and "No project" is there only when such an agent is in none (seen in the offline Worker).
- **glossary.md, "Name and task … replaced once, after the first run ends".** The condition in the code is not "first run" but "the name still equals the first 60 characters of the task" at the time a judge's verdict with a title is kept (`src/agent.ts`); whether the judge writes a title only for a first run was not checked here.
- **glossary.md, "Repository … Fixed at start".** True of the agent. The project's repository is a separate, changeable value that the page prints beside it (ST14).
- **foundations/navigation.md, addresses.** `/new?project=` with an unknown id or an empty value behaves as `/new` with no notice (seen). `/` on a wide page is not only "the list and the new-agent screen": it is where "Archive" and "Mark as unread" send the owner, with the cursor placed in the task box.
- **foundations/navigation.md, "What is kept": "the last model, project and repository chosen … under a hash of the name, never the name".** The model and thinking level are kept in clear (`last-choice` = `anthropic/claude-sonnet-5-5 medium`, seen); only the place is a hash, and it is a hash of the project's *id* or the repository's name. No repository is kept separately any more (`last-repository/` is read for old devices only).
- **state-machines.md P21.** "failed (draft kept)" is right; add that "started" is two steps (the Worker's answer, then the list read, then the address is replaced) and that the request id is keyed on text and files only. Fuller entry above.
- **goal.md, "Drafts are kept in the tab at once and on the Worker after 0.7 s".** Holds here too; one addition: the new-agent screen has a single draft ("new") for all three of its addresses.
