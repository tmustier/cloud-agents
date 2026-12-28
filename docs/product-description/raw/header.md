# Raw: header cluster (Changes; the chat's title bar, menu and sheet)

From the drafting of [chat/changes.md](../chat/changes.md) and [chat/header-and-menu.md](../chat/header-and-menu.md). Source commit `503c472`. "Preview" is `node scripts/preview-page.mjs 4173` (invented agents; Changes is always a *saved* reading of three files or *none*). "Offline" is `npm run dev:offline` (real Worker, stand-in model, no containers, one person). Sizes are 390×844 (phone), 1000×800 and 1440×900. Pictures are in `pictures/header/`.

## Triage candidates

### H-1. A member with read-only access is told a line comment was "Added to your message" when there is no message
- **Where:** Changes, on an agent shared to read.
- **What happens / expected:** pressing a line opens the comment field; "Add to message" closes it and leaves "Added to your message: Why an hour?" under the line. There is no message box (the dock shows "Read-only. This is Grace Hopper’s agent, shared with the workspace to read."), so the comment is discarded. Expected: no comment field for someone who cannot send.
- **Reproduce:** preview, `/a/theirs-read/changes`, press line 3, type, Ctrl+Enter.
- **Why:** `web/chat.tsx` passes `onComment={comment}` to `Changes` for everyone; `comment` does `composer.current?.insert(...)`, and `composer` is null when `access === "view"` because `ReadOnly` is drawn instead of `MessageBox`. `web/diff.tsx` records the note in `made` regardless.
- **Severity:** high (silently different from what was confirmed; loses what was written). **fix.**
- **Status:** seen, preview, 1440×900 (`wide-read-only-member-comment-goes-nowhere.png`).

### H-2. A failed title-bar or menu action is reported at the end of the conversation, usually off screen
- **Where:** every item of the ⋯ menu and the sheet, the bar's Archive button, the chips' ×, the model chooser, "Show earlier messages".
- **What happens / expected:** the reason ("This conversation is still too short to compact.", "still running: …", "Can't reach the server.", "only its owner can do this") is drawn as a red notice after the last row of the conversation. Scrolled up, on a long conversation, or with Changes in place of the chat (below 1200 px), nothing visible happens: the sheet closes and that is all. Expected: feedback where the press was.
- **Reproduce:** offline, a conversation several screens long, scroll to the top, ⋯ → "Compact the conversation". The notice was 9,766 px below the viewport.
- **Why:** `web/chat.tsx` has one `useAction()` for the whole chat and one `<Notice problem={action.problem} />` inside `.rows`.
- **Severity:** high (affects every action in the bar; a refusal looks like success). **fix.**
- **Status:** seen, offline, 390×844 (`phone-compact-refused-nothing-on-screen.png`).

### H-3. A press while another of the chat's actions is in flight is dropped without a word
- **Where:** the same controls as H-2.
- **What happens / expected:** `useAction.run` returns `false` at once if a run is in progress; `act` ignores that. So "Pin" pressed while "Stop it and its agents" (which can take many seconds), a compaction request (up to 1.5 s), or "Show earlier messages" is in flight does nothing and shows nothing. Only the bar's Archive button is disabled meanwhile; menu and sheet items are not. A model or thinking choice dropped this way is worse: `configure` sets `picked` before calling `run`, and only the dropped work would have cleared it, so the chooser shows the new model for good although it was never sent (belongs to model-context-cost; noted here because the cause is shared).
- **Reproduce:** read only. With `PREVIEW_SLOW_MS=3000`: ⋯ → Pin, then at once ⋯ → Mark as unread.
- **Why:** `web/hooks.ts` `useAction` (`if (running.current) return false`), `web/chat.tsx` `act`, `configure`.
- **Severity:** high (silent loss of an instruction; the stuck chooser is "silently different from what was confirmed"). **fix.**
- **Status:** read only.

### H-4. An open sheet or menu swaps "Stop it and its agents" and "Compact the conversation" in the same slot
- **Where:** the bottom sheet (narrow) and the ⋯ menu (wide), open while a run starts or ends.
- **What happens / expected:** the items are redrawn live. When the run ended with the sheet open, the red "Stop it and its agents" became "Compact the conversation" in place and "Archive" appeared below. The reverse happens when a schedule, a watch or a child's report starts a run. A press aimed at "Compact" can land on "Stop it and its agents", which removes schedules and watches for good and shuts down sandboxes down the whole family.
- **Reproduce:** offline, 390×844: send a long message (the stand-in writes 30 ms a word), open ⋯ while it works, wait.
- **Why:** `web/chat.tsx` `ownItems`: `...(busy ? [stop] : [compact])` in one array position; `Drawer` and `Menu` map it on every draw.
- **Severity:** high (one place, two unrelated actions, one of them irreversible). **fix / product call.**
- **Status:** seen, offline, 390×844.

### H-5. "Stop it and its agents" acts at one press with no confirmation, and its warnings are thrown away
- **Where:** ⋯ menu, sheet, palette, "/" in the message box, while a run is in progress.
- **What happens / expected:** one press ends the run of the agent and of every agent below it, removes every schedule, ends every watch, closes every portal and shuts every sandbox down. None of it comes back. The bar's Archive, which can be undone, takes two presses. In the wide menu the item is not marked in any way (the sheet makes it red). The Worker returns `warnings` when a sandbox's files could not be saved; `api.stopTree` discards the body. A large family can outlast the page's 30 s limit and show the browser's timeout words although the stop continues.
- **Reproduce:** read only (the route was exercised by curl, not from the page).
- **Why:** `web/chat.tsx` `ownItems` (`api.stopTree`), `web/api.ts` `change`, `src/index.ts` `stop` route (sequential `for … await stop`), `src/agent.ts` `stop`.
- **Severity:** high. **product call** (confirmation, naming), **fix** (warnings).
- **Status:** read only; the item and its red colour seen (`phone-sheet-while-working-stop-in-red.png`).

### H-6. "Mark as unread" is undone by Back
- **Where:** ⋯ → "Mark as unread", narrow and wide.
- **What happens / expected:** the page sets seen-through to 0 and then *pushes* `/` onto history. The chat is therefore the previous entry: the phone's or browser's Back from the list reopens it, its end is in view, and it is marked read again. Expected: leaving for the list as a step back (as Archive does with `toList()`).
- **Reproduce:** preview, 390×844, `/a/devloop`, ⋯ → Mark as unread (row bold), browser Back, Back again: row no longer bold.
- **Why:** `web/chat.tsx` `run: async () => { await api.seen(id, 0); go("/"); }`; `go` pushes. On wide `go("/")` also lands on the new-agent screen.
- **Severity:** medium. **fix.**
- **Status:** seen, preview, 390×844; wide landing on `/` seen offline at 1440×900.

### H-7. Changes is read only when the chat opens and when a run starts or ends; nothing says how old it is
- **Where:** the Changes stat and the Changes screen.
- **What happens / expected:** `useChanges(id, String(busy))` reads on mount and on each flip of `busy`. During a run of any length the screen shows the files as they were when the run began (or when the chat was opened). It is not read again when the page is shown again, when Changes is opened, or on a timer, and there is no refresh control. A *saved* reading says "as of 4m ago"; a *live* one says nothing, though it can be an hour old in an open tab, and files changed by a schedule's script, the Desktop or a terminal never trigger a read. If the run ends while the first read is still in flight (the request may take 15 s on the Worker, 30 s on the page), the second read is dropped by `useAction` and the screen keeps the mid-run state until the next run.
- **Reproduce:** read only; the offline Worker has no containers and the preview's answer never changes.
- **Why:** `web/changes.tsx` `useChanges`; `web/chat.tsx` `useChanges(id, String(busy))`; `web/hooks.ts` `useAction`.
- **Severity:** medium (wrong but recoverable by reopening the agent). **fix / product call.**
- **Status:** read only.

### H-8. A failed read of Changes has no retry, and a first failure leaves no trace in the bar
- **Where:** Changes.
- **What happens / expected:** on failure ("Could not read the sandbox's changes: it took too long", "Can't reach the server.") the notice shows in the Changes screen above whatever was there before. There is no "try again"; closing and opening Changes does not read; only a run starting or ending, or leaving the agent and returning, does. If the first read fails there is no stat in the bar, so on a wide page nothing shows that anything was attempted.
- **Why:** `web/changes.tsx` (`Notice`, no refresh exposed from `useChanges`), `src/sandbox.ts` `#askPython` (15 s).
- **Severity:** medium. **fix.**
- **Status:** read only.

### H-9. Below 1200 px a line comment is added to a message box that is not on screen
- **Where:** Changes on a phone and on a page 860–1199 px wide.
- **What happens / expected:** Changes replaces the chat. "Add to message" inserts the chip into the hidden chat's message box and leaves the note. The owner must press back to find the chip and send; nothing on the Changes screen offers to send or shows the message growing.
- **Reproduce:** preview, 1000×800 or 390×844, `/a/asks/changes`, comment on a line, then "Back to the chat".
- **Why:** `web/page.css` `.agent[data-beside] > .chat { display: none }` until `@media (width >= 1200px)`; the `Chat` stays mounted so `composer.current` exists.
- **Severity:** medium. **product call.**
- **Status:** seen, preview, 1000×800 and 390×844 (`1000px-changes-replaces-chat-on-a-wide-page.png`, `phone-changes-comment-added-message-box-not-in-view.png`).

### H-10. The note "Added to your message" is not tied to the chip, and typed comments are discarded without asking
- **Where:** under a commented line in a diff.
- **What happens / expected:** the note stays after the chip is deleted from the box and after the message is sent (still saying "your message"), and disappears when the file is folded, Changes is closed, or the page reloads, while the chip remains. A comment being typed is thrown away by pressing the same line again, folding the file, closing Changes (including pressing the stat) or opening another agent.
- **Reproduce:** preview, 1440×900: add a comment, send; the note remains. Press the stat twice; the note is gone.
- **Why:** `web/diff.tsx` keeps `made` and `draft` in the `Diff`'s own state; `File` unmounts `Diff` when closed (`open && …`); `Changes` unmounts with the route.
- **Severity:** medium. **fix.**
- **Status:** seen, preview, 1440×900 (`wide-comment-sent-code-as-markdown-quote-note-stays.png`).

### H-11. Selecting text within a diff line opens the comment field and loses the selection
- **Where:** any commentable line.
- **What happens / expected:** dragging across part of a line to copy it ends in a click on that line; the field opens, takes focus, and the selection is gone. Expected: a selection is not a press (the code intends this).
- **Reproduce:** preview, 1440×900: drag from x=950 to x=1080 on line 3 of `src/alerts.ts`.
- **Why:** `web/diff.tsx` `Line`: `onClick={canAsk && getSelection()?.isCollapsed !== false ? onAsk : undefined}` reads the selection while drawing, not at the click. The reverse also follows: if anything on the page was selected when the diff was last drawn, lines do not respond until it is drawn again (inferred).
- **Severity:** medium. **fix.**
- **Status:** seen, preview, 1440×900 (`wide-selecting-text-in-a-line-opens-the-comment-field.png`).

### H-12. Each press of the Changes stat adds a history entry
- **Where:** the stat on a page 1200 px or wider, where it toggles Changes.
- **What happens / expected:** open, close, open, close made `history.length` go from 3 to 7. Back then replays each toggle before leaving the agent. Expected: closing is a step back, as "Back to the chat" is.
- **Why:** `web/chat.tsx` `onOpen={() => go(showChanges ? `/a/${id}` : `/a/${id}/changes`)}`; `go` pushes.
- **Severity:** low. **fix.**
- **Status:** seen, preview, 1440×900.

### H-13. On a phone the line under the name loses the model as soon as the agent has changes
- **Where:** the title bar on a narrow page.
- **What happens / expected:** "477.3K/1M · $12.23 · Opus 5.5 med" is cut to "477.3K/1M · $12.23 · O…" when the stat ("+25 −15") and the Archive button share the bar. The model and thinking level are then nowhere on the chat screen. With Archive armed the title is squeezed further.
- **Why:** `web/chat.tsx` (`.under` inside `.title`, which is the only flexible part of `.bar`), `web/page.css` `.under { text-overflow: ellipsis }`.
- **Severity:** medium. **product call.**
- **Status:** seen, preview, 390×844 (`phone-title-bar.png`, `phone-archive-armed-squeezes-title.png`).

### H-14. The line under the name has a 16 px press target; pressing the name does nothing
- **Where:** narrow title.
- **What happens / expected:** `.under::after { inset: -22px 0 -8px }` is meant to extend the target over the name, but `.under` has `overflow: hidden`, which clips it. `elementFromPoint` on the name returns the `h1`.
- **Why:** `web/page.css` `.under`, `.under::after`.
- **Severity:** low. **fix.**
- **Status:** seen (measured), preview, 390×844.

### H-15. The line under the name shows three unrelated things in turn
- **Where:** narrow title.
- **What happens / expected:** `facts ?? agent?.activity ?? agent?.repo ?? " "`: the status line ("Asks whether to merge pull request 12") until models and the live link load, then figures; the repository if there is no status line. The accessible name is "About this agent: " plus whichever.
- **Why:** `web/chat.tsx`.
- **Severity:** low. **product call.**
- **Status:** read only (the figures form seen).

### H-16. The Rename dialog has no title, no Cancel and no way out by touch; an empty name closes it silently
- **Where:** ⋯ → Rename.
- **What happens / expected:** a field and a "Rename" button. A press outside does nothing. On a phone the only way to leave without renaming is to submit the unchanged name. Emptying the field and pressing "Rename" closes the dialog with no rename and no word. The dialog closes at submit, before the Worker answers, so a failure is reported under H-2 and the typed name is gone. No length limit in the page or the Worker.
- **Reproduce:** preview, 390×844.
- **Why:** `web/chat.tsx` `Rename` (`<form method="dialog">`, no close button, no `maxLength`); `src/index.ts` `name` route.
- **Severity:** medium. **fix.**
- **Status:** seen, preview, 390×844 (`phone-rename-dialog.png`) and 1440×900 (`wide-rename-dialog.png`).

### H-17. Archive needs two presses in the bar and one everywhere else
- **Where:** the bar's button against the menu or sheet item, the palette, "/" and ⌘⇧E; with a landed branch also the next steps' "Archive".
- **What happens / expected:** on a phone both the two-press icon and the one-press sheet item are a thumb apart. The protection is against a stray tap on the icon, not against archiving.
- **Why:** `web/archive-button.tsx` against `ownItems` in `web/chat.tsx`.
- **Severity:** medium (inconsistency). **product call.**
- **Status:** seen, preview, 390×844.

### H-18. "Compact the conversation" gives no sign that it started and answers "ok" before it has worked
- **Where:** ⋯ → "Compact the conversation".
- **What happens / expected:** the Worker waits at most 1.5 s for the compaction; if it has not finished with "nothing to do" by then it answers success. The page draws "Making room in its memory…" only while a run is in progress (`busy && …`), and a hand-started compaction is not a run, so nothing shows until the "Earlier conversation, summarized" marker arrives. A compaction that then fails is recorded by the harness (`compactionFailure`) and not shown. While it is under way the item is still offered and can be pressed again.
- **Why:** `src/agent.ts` `compact` (`NOTHING_TO_COMPACT_MS = 1500`), `src/timeline-view.ts` (`busy: live?.run !== undefined`, `compacting`), `web/chat.tsx`.
- **Severity:** medium. **fix.**
- **Status:** read only (inference about "not a run" from `pi-durable`'s `live.js` keeping `run` and `compactions` apart; only the refusal was seen).

### H-19. An address for an agent the reader cannot see shows the owner's whole menu and the Archive button
- **Where:** `/a/<unknown>`; also any chat for the moment before the list has loaded.
- **What happens / expected:** title "Agent", Archive in the bar, and Rename, Put in a project, Pin, Mark as unread, Tokens and cost, Compact, Archive in the menu. Each fails with "no such agent" (H-2).
- **Why:** `web/chat.tsx` `const access = agent?.access ?? "owner"`; `mayArchive` is true when `agent` is undefined.
- **Severity:** low. **fix.**
- **Status:** seen, preview, 1440×900 (`/a/nope`).

### H-20. An archived agent's chat does not say it is archived, and offers Pin and Compact
- **Where:** the chat of an archived agent.
- **What happens / expected:** the only differences are the missing Archive and Desktop buttons and "Restore" in the menu. "Pin" on an archived agent sets a flag with no visible effect (the "Archived" group is not split). Also true when the agent is archived underneath an open chat (by itself, by a parent, after seven days).
- **Why:** `web/chat.tsx` uses `archived` only for `mayArchive`, `hasDesktop` and the Restore item.
- **Severity:** medium. **product call** (owned by chat/archiving.md).
- **Status:** seen, preview, 1440×900 (`/a/gone`).

### H-21. On a wide page the chat never states the repository, the project, the sharing, or whose agent it is
- **Where:** wide title bar and menu.
- **What happens / expected:** the sheet (narrow) shows "weather-app · ada/weather-app" and, to a member, "Grace Hopper’s agent, shared with the workspace to prompt. It works with their sign-ins and at their cost." On wide the repository is nowhere in the chat, the project only as the list's group, the sharing only as the wording of a menu item for the owner, and the sentence about cost is not shown to a prompting member at all (only the placeholder "Message Grace Hopper’s agent").
- **Why:** `web/chat.tsx`: these are inside `narrow && <Drawer…>` only.
- **Severity:** medium. **product call.**
- **Status:** seen, preview (sheet at 390×844; wide bar for `theirs-prompt` at 1440×900).

### H-22. The wide menu opens at the window's corner, away from its button, when something is beside the chat
- **Where:** ⋯ with Changes, Desktop or a portal beside the chat (1200 px and wider).
- **Why:** `web/page.css` `.menu { position: fixed; inset: calc(50px + …) 8px auto auto }`.
- **Severity:** low. **fix.**
- **Status:** seen, preview, 1440×900 (`wide-menu-opens-over-changes-far-from-its-button.png`).

### H-23. Pin gives no feedback in the chat
- **Where:** ⋯ → Pin / Unpin on a narrow page (on wide the row moves in the list beside it).
- **Severity:** low. **product call.**
- **Status:** seen, preview, 390×844.

### H-24. The Changes stat has two visible forms, an accessible name that says a third thing, and vanishes instead of saying "none"
- **Where:** title bar.
- **What happens / expected:** "+25 −15" or, when no lines are counted, "3 files"; named "Changes: 3 files" either way. Lines of files "too long to show" are counted; files beyond the 300 are counted as files only. With nothing changed, nothing recorded, a runner, or a failed first read there is no pill, and on wide then no visible control for Changes (the palette's "Show changed files" remains).
- **Why:** `web/changes.tsx` `ChangesStat`, `changedCount`, `changedLines`.
- **Severity:** low. **product call.**
- **Status:** seen, preview (both the pill and its absence).

### H-25. A line comment quotes the code as Markdown, not as code
- **Where:** the sent message.
- **What happens / expected:** `> ${code}` with no fence. In the owner's bubble the two leading spaces of "  return rain.start - hour;" were gone; a line beginning `#`, `*`, `-`, `>` or containing `__x__` would be formatted (inferred). The path's backticks showed literally in the bubble. The agent gets the raw text, where a line that itself starts with ">" or is empty reads ambiguously.
- **Why:** `web/draft.ts` `toSend`.
- **Severity:** low. **fix.**
- **Status:** seen (indentation, literal backticks), preview, 1440×900.

### H-26. Small wording and listing faults in Changes
- "as of now ago" for a saved reading under a minute old (`ago()` returns "now"). Read only.
- "1 more changed files are not shown." Read only.
- A renamed file shows "renamed" and not what it was called (`from` is sent and unused). Read only.
- Two buttons named "Comment on line 2" when a removed and an added line share a number. Seen.
- The Changes bar does not name the agent (below 1200 px the name is not on screen at all on a phone). Seen (`phone-changes-empty-no-agent-name.png`).
- Nothing says what the changes are measured against ("since its first commit here"), and "It hasn't changed any files." is said of a parent whose children did the editing. Read only.
- "Nothing recorded yet. Changes are recorded after its next run." is a promise the product does not keep for an agent whose next run never uses its sandbox (a reading exists only once a sandbox has run), and it is what an agent that has finished many such runs shows. Words seen (`phone-changes-empty-no-agent-name.png`); the condition read from `src/agent.ts` `changes`.
- **Severity:** low. **fix / product call.**

### H-27. The Rename dialog is shown again on every draw of the chat
- **Where:** `web/chat.tsx` `Rename`: `ref={(element) => element?.showModal()}` with no check for `open` (the Move dialog has one).
- **What happens / expected:** current browsers treat `showModal()` on an open modal dialog as nothing; older ones throw `InvalidStateError`, which here would happen at the next list read (5 s).
- **Severity:** low. **fix.**
- **Status:** read only (no error seen in Chrome).

### H-28. The back arrow's count and the list's counts are computed differently
- **Where:** "All agents, 6 with news" against the filters "Needs you 6", "Unread 3".
- **What happens / expected:** the arrow counts agents (children included) that need you or are unread, other than the open one; the filters count families. They agree by coincidence in the preview. "With news" is a third name for needs-you-or-unread.
- **Why:** `web/news.ts` `withNews` against `clients/pi-roam/agent-groups.ts`.
- **Severity:** low. **product call.**
- **Status:** read only (numbers seen).

## State machines

### H-M1 ★ The reading of Changes (`useChanges`)
- **Where:** `web/changes.tsx` `useChanges`; called once in `web/chat.tsx` with `when = String(busy)`; shared by the stat, the Changes screen and the next steps (Ship, Review).
- **States:** not read (`changes` undefined, no problem: "Loading…"); read, one of `live` / `saved` / `none` / `runner`; reading again while showing the old answer (no sign); failed with nothing; failed with an old answer still shown.
- **Made from:** `changes`, `useAction`'s `pending` (unused) and `problem`.
- **Moves on:** the chat mounting (keyed by agent id); `busy` changing either way. Nothing else: not the Changes screen opening, not the page being shown again, no timer, no control.
- **Smells:** `useAction` drops a read requested while one is in flight, so the read that matters (at the end of a run) can be lost to a slow one from its start. `busy` itself has two sources (the list's `status === "running"` while *from before*, then `live.busy`), so opening a chat from memory can cause two reads or a spurious flip. "Live" has no age. Extends P20 in `state-machines.md`.

### H-M2 Where Changes, Desktop and a portal sit
- **Where:** the route (`web/hooks.ts` `useRoute`: `changes`, `desktop`, `portal`), `data-beside` on `.agent` (`web/chat.tsx`), three width ranges in `web/page.css`.
- **States:** chat alone; chat hidden and the other screen shown (under 1200 px, with or without the list at 860 px); chat and the other screen side by side (1200 px and over).
- **Smells:** the page's script knows two widths (`useNarrow`, 860 px) and the style sheet three. Controls that assume "beside" (the stat as a toggle, the comment chip appearing in the box) are wrong in the middle range.

### H-M3 ★ A comment on a line (`Diff`)
- **Where:** `web/diff.tsx` (`asked`, `draft`, `made`), `web/line-comment.ts` (`placeOf`).
- **States per file:** no field; field on a line that is placed; field whose line is not certain (*stale*, drawn at the top with "The file changed. Your comment is about:"); plus a list of notes, each placed or silently not drawn.
- **Moves on:** a press on a line (open, move, or close if the same line); Cancel, Escape; "Add to message"; the patch changing (re-placement by text, kind, uniqueness and one unchanged neighbour).
- **Smells:** one field per file but several files can each have one. The typed text survives moving to another line but not closing. State lives in a component that is unmounted by folding the file. Notes are keyed by their text. The click guard reads the selection during drawing (H-11).

### H-M4 A line comment from note to sent message
- **Where:** `web/diff.tsx` (`made`), `web/chat.tsx` `comment`, `web/draft.ts` (`MessageChip` kind `comment`, `toSend`), drafts.
- **States:** noted under the line and a chip in the box; chip deleted (note remains); message sent (note remains); note gone (file folded, Changes closed, reload) with the chip still in the box; for a read-only member, noted with no chip (H-1).
- **Smells:** two records of one fact with no link between them.

### H-M5 A file's fold in Changes
- **Where:** `web/changes.tsx` `File` (`open`).
- **States:** open or closed; first value from "has a patch of at most 8,000 characters".
- **Smells:** decided once per mount: a file that grows past 8,000 characters while open stays open, and every fold is reset when Changes is closed and reopened.

### H-M6 ★ What the ⋯ menu and the sheet contain
- **Where:** `web/chat.tsx` `ownItems`, `items`, `mayArchive`, `hasDesktop`, and the sheet's filter on `usage`.
- **Made from:** `agent` known or not; `access`; `hasOthers(workspace) || agent.sharing`; `agent.project`; `agent.pinned`; `busy`; `archived`; `canArchive(agents, id)`; `narrow`; `models` and `live` loaded.
- **States:** the member's (one item, or none in the sheet once the figures card shows); the owner's at rest (Compact, Archive); the owner's while busy (Stop); archived (Compact, Restore); and the unchosen ones: agent unknown (everything, as owner); waiting for an approval while *from before* (Compact, no Archive); archived and pinned.
- **Smells:** an array rebuilt on every draw and mapped straight into an open menu (H-4). `busy` here is `live.busy`, `mayArchive` mixes `live.busy` with the list's statuses.

### H-M7 ★ The chat's single action slot
- **Where:** `web/chat.tsx` `const action = useAction()`; `web/hooks.ts` `useAction`.
- **States:** idle; one work in flight (`pending`); idle with a `problem`.
- **Shared by:** every menu and sheet item, the Archive button, the model and thinking choosers, "Show earlier messages", jumping to a linked message that needs earlier pages, the chips' ×.
- **Smells:** a second request while one is in flight is refused by returning `false`, which no caller reads (H-3). One `problem` for all of them, drawn in one place (H-2), cleared by whichever action starts next.

### H-M8 The Archive button (adds to P15)
- **Where:** `web/archive-button.tsx`.
- **States:** absent (not own, archived, busy, something below busy or awaiting approval); icon; armed for 3 s; disabled while the chat's action slot is taken.
- **Smells:** the armed state is inside the button, so it is lost without trace when the button is removed by a run starting. The label "Archive" and tooltip "Archive" stay while the accessible name becomes "Press again to archive".

### H-M9 The line under the name (narrow)
- **Where:** `web/chat.tsx` (`facts`), `web/figure-text.ts`.
- **States:** empty; the repository; the status line; the figures. Chosen by which of `models`, `live`, `agent.activity`, `agent.repo` exist.

### H-M10 Dialogs opened from the menu
- **Where:** `web/chat.tsx`: `renaming`, `sharing`, `moving`, `showUsage`, `showMore`.
- **States:** five booleans; in practice at most one true, because each dialog is modal and the sheet closes itself before its item runs. Nothing enforces it.

## Corrections

- **glossary.md, "Beside the chat"** and **foundations/navigation.md, "Two layouts"** say that on a wide page Changes, Desktop or a portal opens as a second column. That is true only from 1200 px. From 860 to 1199 px the page is wide (list on the left) and the other screen *replaces* the chat (`web/page.css`: `.agent[data-beside] > .chat { display: none }`, undone in `@media (width >= 1200px)`). There are three layouts for these screens, not two. Seen at 1000×800.
- **glossary.md, "The bottom sheet"** lists "the menu's actions". It leaves out "Tokens and cost" once the figures card is showing (the card is that door), and it adds things the glossary entry does not mention for a member: "…’s agent, shared with the workspace to …".
- **glossary.md, "Chip"** says a line comment is a chip in the message box. Add that it also leaves a separate note under the line ("Added to your message: …") which is not a chip and not kept.
- **state-machines.md P20** lists Changes' states as nothing recorded / live / saved / loading / failed. Missing: the runner state, "reading again with the old answer showing", and that a failed read keeps the old answer. See H-M1.
- **state-machines.md P15** is right; add "absent" and "disabled" (H-M8).
- **foundations/turn-model.md, "What the owner can do during a run"** says the owner can "open Changes (read live from the running sandbox)". It is read once when the run starts and once when it ends, not during (H-7).
- **foundations/objects.md, "What is whose"** says a member does not get "the ⋯ menu's actions other than 'Tokens and cost'". Right for the menu; the member does get the line-comment field in Changes, which a read-only member cannot use (H-1).
- **goal.md** quotes the phone's line as "477.3K/1M · $12.23 · Opus 5.5 med". That is the full text and the accessible name; on a 390 px screen with the stat and Archive in the bar it shows as "477.3K/1M · $12.23 · O…".
