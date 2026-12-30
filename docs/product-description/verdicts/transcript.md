# Transcript and made things

Compared [December 26](../raw/transcript.md) with `8fc68b4` and the changes in `899fe9d`. The [transcript](../chat/transcript.md) and [made things](../chat/made-things.md) distinguish the page’s current behaviour from older fixtures.

| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| TR-1 | fixed | `Agent.#abortRun` writes a passive, timestamped stop event; `rowsOf` shows “Run: Stopped”. Saw the event in the offline Worker, including after reload. It marks interruption, not which person pressed Stop. |
| TR-2 | fixed | `folded` puts an interim sentence followed by a call inside the work fold when a section ends, instead of presenting it as a final answer. A new wake still starts a visible section. Pi chat-model tests check the interim answer is retained inside. |
| TR-3 | fixed | A quiet section now includes the final call or thought, not a slice ending at minus one. `test/whose-move.test.ts` covers both a human prompt and a webhook. |
| TR-4 | fixed | `keep` preserves the partial answer, live output, queue and failure in the chat, including on the device when they fit. `test/phone.test.ts` covers the retained live state. See TR-17 for stale labelling. |
| TR-5 | gone | At the base compaction already took precedence. `Chat` now also shows work between tools when the last committed row is steps and no live tool or partial remains. |
| TR-6 | fixed | `StepsRow` prefers an executing call to pending work, shows “waiting” for a parked call and does not present the last finished tool as current. |
| TR-7 | kept | Returning to the end still permits folding. The existing answer anchor in `Chat` reduces jumps. Deferring until another gesture would alter when the work closes. |
| TR-8 | kept | Unchanged list reads now avoid replacing agents (`useAgents`). The 60 px follow threshold remains for new rows, actual list changes and resizes. Exact scroll locking would change follow behaviour. |
| TR-9 | gone | `Chat` already places an unread long answer at its beginning or prioritises an outstanding question or approval. There is still no separate unread divider. |
| TR-10 | fixed | A missing target waits for fresh data and can load earlier pages. On exhaustion `Chat` reports “That message isn’t available.” Links remain limited to addressable rows. |
| TR-11 | fixed | `rowsOf` now takes the web reader’s ID and keeps a lone other author’s name. Pi model test covers Ada’s message read by Bob. Agent messages still use a linked name in a right-hand bubble. |
| TR-12 | fixed | `page.css` wraps an opened summary’s gist including long unbroken text. The closed preview stays single-line. |
| TR-13 | fixed | `errorText` already extracts provider messages on retry. The final run line now does the same and separates fallback reason words. Offline refusal showed the message and countdown. |
| TR-14 | kept | `ChatRow` offers actions by row type. Only committed speech has copy or quote semantics; adding controls to every tool, report and event would be a new interaction. |
| TR-15 | fixed | `toQueued` carries author and files; `Chat` renders the other sender and `Files`. Verified a waiting file and its subsequent withdrawal. |
| TR-16 | fixed | `workedFor` now appends failed-call counts even to duration headings. The elapsed figure still measures wall time to the answer, not active execution. |
| TR-17 | fixed | `Chat` labels stale state “Reconnecting…” and stops treating it as current work. Failed list reads can include the last refresh time (`useAgents`). Silence is detected after the stream timeout, not immediately. Also B-13 and B-14. |
| TR-18 | kept | `MadeRow` keeps outputs visible by kind when work folds. A separate fold or reordering would also move interactive maps and live pages. |
| TR-19 | kept | `madeBy` includes tool images in the strip without inferred captions. Selecting which evidence to hide or rename is a product choice. |
| TR-20 | fixed | `sentFile` retains the original call’s note beside its file. `FileNote` shows it on the page even when the tool folds. Tested the shared client model and a narrow offline chat. INS-12 is the same omission. |
| TR-21 | kept | A call, the child it started and the family summary have different scopes. `StartedAgents` substitutes the linked child once the list supplies it. |
| TR-22 | fixed | `toTimelineEntry` marks shortened arguments, output and patch independently. Web and Pi use `expandedCall`. `test/timeline.test.ts` covers sibling calls, hidden text, live updates and a result arriving after expansion. At 390 px in the preview only the shortened sibling had “Show all of it”; “Show less” restored its short text. |
| TR-23 | kept | A human message stays visible in full. Folding it by length would hide requested context and introduce a cutoff. |
| TR-24 | kept | `timelinePage` serves 50 entries, not a turn. A page can start in the middle; expanding to turn boundaries could require retrieving arbitrarily long histories. |
| TR-25 | fixed | On the Worker’s “no such agent” response `Chat` omits the composer. Opened a nonexistent UUID on the offline Worker: refusal and no textbox. |
| TR-26 | fixed | `Said` excludes links, buttons, pictures and media in the event path from the bubble’s action-strip toggle. |
| TR-27 | kept | The Markdown component deliberately treats pictures as links. Raw HTML is not an interactive page; agent-sent HTML runs in a separate sandbox. Syntax and maths renderers are not configured. |
| TR-28 | kept | Browser find depends on mounted, loaded text. The palette searches messages, not every tool output. Full-history search is a separate feature. |
| TR-29 | fixed | New: a withdrawn spoken task could otherwise claim a later reply when its ID appears in the history. `VoiceReplies.read` retires it without activating a reply callback. |
| TR-30 | fixed | New: a place photo opened behind the full-screen map. The phone interaction rule found the dead press. Reproduced by picking two places and tapping a photo. Removed the stacking override and verified what receives a tap in `test/offline.e2e.test.ts`. |
