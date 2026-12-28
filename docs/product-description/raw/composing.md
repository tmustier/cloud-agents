# Raw: the message box and sending (`composing` cluster)

Hand-back for [chat/composing.md](../chat/composing.md) and [chat/sending.md](../chat/sending.md). "Offline Worker" means `npm run dev:offline` at `http://localhost:8788` (the real Worker; a stand-in model that repeats the message at 30 ms a word, so a 400-word message keeps the agent working for about 12 s). "Preview" means `node scripts/preview-page.mjs 4173` (invented agents, production build). Sizes are 1440×900 (wide) and 390×844 with touch emulated (narrow), on 2026-12-26. Pictures are in `pictures/composing/`.

How the timing cases were made: `window.fetch` was wrapped in the page so that a chosen request could be delayed before it left, delayed after the Worker answered, failed before it left, failed after the Worker had answered, or answered with 401. A 20 ms sampler recorded the box's text, the button's label, each bubble's note and "Working…". Nothing in the repository was changed.

Entries are `SE-n` (sending and stopping) and `CO-n` (composing). Severity and `fix` / `product call` as goal.md defines them.

## Triage candidates

### SE-1 "Stop it and its agents" throws away messages that were waiting for the agent
- **Where:** ⋯ → "Stop it and its agents" (wide), the bottom sheet (narrow), the palette, `/stop` in the box, with a bubble marked "Sending to the running agent" or "Queued" on screen.
- **What happens / expected:** the waiting bubble vanishes and the box stays empty; the text exists nowhere. The Stop button, for the same situation, writes the text back into the box. Expected: the same return, or at least no loss.
- **Reproduce:** send a long message; while it works send "steer that will be lost"; ⋯ → "Stop it and its agents". Picture `wide-stop-it-and-its-agents-steer-gone-not-in-box.png`.
- **Why:** `web/chat.tsx` `ownItems` runs `api.stopTree(id)` and nothing else; only `stop` (the box's `onStop`) reads `live.queued` and returns it. `src/agent.ts` `stop` aborts the harness, which withdraws `onAbort: "withdraw"` messages.
- **Severity:** high (loses work). **Fix.**
- **Status:** seen, offline Worker, wide.

### SE-2 A stop made anywhere but this page's Stop button loses the waiting messages (or moves them to another device's box)
- **Where:** two tabs or devices on one agent; `cloud-agents abort`; another member's Stop; `agent_stop` by a parent.
- **What happens / expected:** the waiting bubble vanishes in the tab that sent it and its box stays empty. If another tab pressed Stop, that tab's box gets the text (and, 0.7 s later, the Worker's draft, so it follows from there). If the API was used, nobody gets it. Expected: the writer gets their text back wherever they are, or is at least told it was withdrawn.
- **Reproduce:** tab 1 sends a long message then "steer from tab one"; tab 2 (box empty) presses Stop → "steer from tab one" is in tab 2's box. Or `curl -X POST …/agents/<id>/abort` → gone.
- **Why:** returning withdrawn text is done in the pressing page from its own snapshot of `live.queued` (`web/chat.tsx` `stop`); the Worker's `abort` returns nothing and records nothing about what it withdrew.
- **Severity:** high (loses work). **Fix** (the Worker should own "what was withdrawn, and whose").
- **Status:** seen, offline Worker, wide (two tabs; API abort). Another member's Stop: read only (`writtenBy(me, text)`).

### SE-3 Stop returns a withdrawn message without its attachments
- **Where:** Stop button with a waiting message that had a file.
- **What happens / expected:** the box gets "steer with file notes.txt" as words; no chip, no file. Re-sent, the agent receives the name and nothing else, with no warning. Expected: the chip back, as after a failed send.
- **Reproduce:** while the agent works, send "steer with file" + a file; press Stop. Picture `wide-stop-returns-withdrawn-message-without-its-attachment.png`.
- **Why:** `stop` returns `string` (`own.join("\n\n")`), and `MessageBox` sets `[dropped]`; `QueuedMessage.files` is available in `live.queued` and ignored.
- **Severity:** high (silently different from what was sent). **Fix.**
- **Status:** seen, offline Worker, wide.

### SE-4 Stop does not stop a message that is still on its way; it arrives afterwards and restarts the agent
- **Where:** Stop pressed while a bubble still says "Sending…" (slow connection), 0.7 s or more after the press of Send.
- **What happens / expected:** the run stops; "Sending…" stays; when the request lands the agent is at rest, so the message starts a new run. Nothing comes back to the box. Expected: Stop also cancels what this page is still sending, and returns it.
- **Reproduce:** delay `POST …/messages` by 3 s; send a steer; press Stop 1 s later. Sampler: `Stop (disabled)` at 64.7 s, no "Working…" at 64.9 s, "Working…" again at 66.5 s.
- **Why:** `stop` only looks at `live.queued`; the in-flight request (`useSending`'s chain) has no abort signal and is not consulted. `deliver` clears `stopped` and starts a run whatever the steer flag.
- **Severity:** high (one action doing the opposite of what was asked). **Fix.**
- **Status:** seen, offline Worker, wide.

### SE-5 A reload while a message is being sent puts a delivered message back in the box, to be sent twice
- **Where:** any reload (or the page's own reload after a sign-out, or a phone discarding the tab) between the press and the Worker's answer.
- **What happens / expected:** after the reload the conversation has the message and its answer, and the box holds the same text as a draft (which is then also saved to the Worker and follows to other devices). Enter sends it again with a new key. Expected: the page finds out whether it arrived (it has the key) before offering it again.
- **Reproduce:** delay the answer of `POST …/messages` by 6 s; send "reload mid send"; reload after 0.8 s. Picture `wide-reload-mid-send-message-delivered-and-back-in-box.png`.
- **Why:** `web/draft.ts` `storedDraft` puts `leaving` before the draft whenever nothing is flying in this page load; `leaving` holds the message but not its key; `tried` (the key) is a ref and dies with the page; the Worker is not asked.
- **Severity:** high (duplicate message offered silently). **Fix.**
- **Status:** seen, offline Worker, wide. Duplicate confirmed (four occurrences of the text: two messages, two answers).

### SE-6 A box with anything in it has no Stop button
- **Where:** the message box while the agent is busy.
- **What happens / expected:** the button is Send as long as the box holds one character: a half-typed steer, an old draft, a draft adopted from another device, text returned by a failed send or by an earlier Stop. To stop, the owner must delete their text (or know the ⋯ menu's heavier "Stop it and its agents"). Expected: stopping never costs a draft.
- **Reproduce:** type one letter while the agent works. Or open a second tab holding yesterday's draft: no Stop during the whole run.
- **Why:** `web/message-box.tsx`: `onStop !== undefined && message.length === 0 && !hasJustSent ? <Composer.Stop/> : <Composer.Submit/>`.
- **Severity:** high (a dead end for the most urgent action; affects every chat). **Product call.**
- **Status:** seen, offline Worker and preview, both sizes.

### SE-7 The Send button turns into Stop under the finger 0.7 s after sending
- **Where:** the round button, after any send to an agent that is or becomes busy.
- **What happens / expected:** press Send; the button greys for 0.7 s; then the same spot is Stop. A second press before 0.7 s does nothing; after, it stops the run just started (and, per SE-4, may not stop the message). The two differ only by icon and colour; no label, no tooltip on touch. Expected: a destructive control does not replace a constructive one in place on a timer.
- **Reproduce:** send; press again about a second later.
- **Why:** `SWAP_MS = 700` (an agent default), `hasJustSent`.
- **Severity:** medium (recoverable, but a designed-in mis-press). **Product call.**
- **Status:** seen (the swap at +0.68 to 0.70 s), offline Worker, wide; narrow in the preview.

### SE-8 Nothing says a run was stopped, by whom, or that an answer was cut short
- **Where:** the chat and the list after Stop; every other tab and member.
- **What happens / expected:** the answer being written stops mid-sentence and stays as an ordinary answer with a time and Copy / Quote / Link; no "stopped" line; the row has no mark and no status line; in another tab the run just ends. Expected: a visible end ("Stopped by you at 14:02"), and a cut answer marked as cut.
- **Reproduce:** stop a long answer; look; reload. Picture `wide-after-stop-partial-answer-kept-and-withdrawn-back-in-box.png` (answer ends at "w205" of 400).
- **Why:** an aborted run's failure reason is "aborted", which `web/chat.tsx` excludes from "The run ended:"; `#settleRun` drops `asked` and keeps no outcome; the partial assistant message is committed as an entry by the harness.
- **Severity:** medium (state not shown; affects shared agents most). **Product call.**
- **Status:** seen, offline Worker, wide.

### SE-9 "Sending to the running agent" gives no idea when, and waits silently behind a long step or an approval
- **Where:** any steer.
- **What happens / expected:** the label stays until the agent's next gap between steps. Two steers during a 12 s answer waited about 7 s; a steer during an approval waits as long as the approval (up to 24 h) with no "Working…" either. The words suggest transit ("Sending") when the message has been delivered and is waiting to be read. Expected: wording and state that say "delivered, will be read when it finishes *this step*", and something different when the agent is parked.
- **Reproduce:** send a 400-word message, then a steer. Or start the approval agent (see raw/approvals.md) and send a message while the card shows.
- **Why:** `web/chat.tsx` labels `live.queued` items by `message.steer`; the harness takes steers between model requests / tool results.
- **Severity:** medium. **Product call** (copy and a parked state).
- **Status:** seen, offline Worker, wide. Picture `wide-two-steers-waiting-sending-to-the-running-agent.png`.

### SE-10 A second message typed quickly after the first is "Queued", not a steer
- **Where:** the box at rest; two messages in quick succession (within the first one's delivery time: about 0.2 s locally, more on a slow connection); also a message typed just as something else wakes the agent.
- **What happens / expected:** the second bubble says "Queued" and waits for the whole run to end, where the same message typed a moment later would have been read at the next step. The owner did nothing different. Expected: one behaviour for "I sent this while it was working", decided when the message is delivered, not when the key was pressed.
- **Reproduce:** delay `POST …/messages` by 1.5 s; send "one …" and 0.4 s later "two quick". Picture `wide-second-quick-message-shows-queued-not-steered.png`.
- **Why:** `send={(message) => post(message, busy, true)}` captures `busy` at the press; `useSending` delivers later; `deliver` maps `steer: false` to `whenBusy: "followUp"`.
- **Severity:** medium (inconsistent; two labels nobody can choose between). **Fix** (or a product call on whether the page should ever queue).
- **Status:** seen, offline Worker, wide.

### SE-11 The retry key protects only an unchanged resend
- **Where:** a failed send whose request did reach the Worker (lost answer, time-out), when the owner typed meanwhile or edits the returned text.
- **What happens / expected:** the box holds "first text ⏎⏎ what was typed since"; the conversation already has "first text" and the agent is working on it, while the box says "Can't reach the server." Pressing Send delivers "first text" again inside a new message. Only pressing Send with the box exactly as it failed reuses the key. Expected: the page learns the first message arrived and removes it from the box.
- **Reproduce:** make the page drop the Worker's answer to `POST …/messages`; send; observe bubble + "Working…" + box + notice together. Picture `wide-answer-lost-message-arrived-but-box-says-cant-reach.png`.
- **Why:** `tried.current = { said, key }` is compared with `JSON.stringify({ text, files })` of the whole box.
- **Severity:** medium. **Fix.**
- **Status:** seen (the contradiction on screen, and the unchanged resend counted once), offline Worker, wide. The changed-text duplicate is read.

### SE-12 A withdrawn message shows "Sending…" for up to 4 s after Stop; a retried one shows doubled for 4 s
- **Where:** the end of the conversation.
- **What happens / expected:** Stop within 4 s of a steer's delivery: the text is in the box and also greyed with "Sending…" for 1.7 to 2.4 s. A retry of a message that had arrived: a greyed "Sending…" copy under the real bubble for the full 4 s. Expected: no bubble for a message that is not being sent.
- **Reproduce:** steer, then Stop about a second later. Picture `wide-after-stop-withdrawn-message-in-box-and-still-sending.png`.
- **Why:** `web/sending.ts`: the entry stays `DELIVERED_MS = 4000` after delivery and is hidden only while `hasArrived` finds the same text in `queued` or in a row newer than `since`.
- **Severity:** low. **Fix** (match by key).
- **Status:** seen, offline Worker, wide.

### SE-13 Leaving the chat and coming back while a message is on its way hides it, and lets a later message overtake it
- **Where:** a slow send; the owner looks at another agent or the new-agent screen and returns.
- **What happens / expected:** on return there is no "Sending…" bubble and the box is empty; the message appears when it lands. A message sent after returning was delivered first. If the first fails meanwhile, the text is silently back in the box with no notice. Expected: the in-flight message is visible wherever the owner looks at that chat, and order is kept.
- **Reproduce:** delay `POST …/messages` by 6 s; send "left while sending"; open New agent; reopen the chat; send "second after returning". Conversation order: second, then first.
- **Why:** `useSending`'s `sending` state and `last` promise chain belong to the `Chat` component, which is keyed by agent id and unmounted on leaving (`web/main.tsx`); `flying` in `web/draft.ts` knows a send is in flight but only uses it to keep `leaving` out of the box.
- **Severity:** medium. **Fix.**
- **Status:** seen, offline Worker, wide.

### SE-14 The failure notice outlives the failure, and a time-out shows the browser's raw words
- **Where:** the notice above the box.
- **What happens / expected:** "Can't reach the server." stays after the connection is back, until the box is edited or the send repeated. A send that hangs for 30 s fails with the `AbortSignal.timeout` message ("signal timed out" in Chrome). Expected: the notice clears or offers "Try again"; a time-out says so in the page's own words.
- **Reproduce:** set the browser offline, send, set it online, wait.
- **Why:** `failed` is cleared only in `onValueChange` and at the next `submit`; `problemOf` maps only `TypeError` to "Can't reach the server.".
- **Severity:** low. **Fix.**
- **Status:** stale notice seen, offline Worker, wide. Time-out wording: the error's text checked in the browser, the notice read.

### SE-15 A send cannot be cancelled
- **Where:** a bubble saying "Sending…" for seconds on a bad connection.
- **What happens / expected:** nothing on it can be pressed; the box is empty; Stop (if it shows) does not affect it (SE-4). Expected: a way to take it back while it has not arrived.
- **Why:** `api.send` is called with only a 30 s time-out signal.
- **Severity:** medium. **Product call.**
- **Status:** read; the 3 s and 6 s "Sending…" states were seen.

### SE-16 Stop on one device puts messages written on another device, in Slack or from the CLI into this box; a member's Stop discards the owner's
- **Where:** Stop button; several interfaces or members on one agent.
- **What happens / expected:** the owner's page returns every waiting message without a routing line, wherever it was written. A member's page returns only that member's; the owner's waiting steer is withdrawn and returned to nobody. Expected: each writer gets their own back.
- **Why:** `web/chat.tsx` `stop`: `isMine ? waiting.filter((text) => withoutEnvelope(text) === text) : …writtenBy(me, text)`; Slack delivers with `source: "user", requester: owner` (`src/index.ts`), so no routing line.
- **Severity:** medium. **Fix** (with SE-2).
- **Status:** two tabs seen; Slack, CLI and member cases read only.

### SE-17 Stop while an approval waits leaves the approval behind
- Same finding as AP-1 and AP-2 in [raw/approvals.md](approvals.md), reached from the sending side: after Stop the button is Send, the tool call says "stopped", the waiting steer is back in the box, and the card with "Approve"/"Refuse", the row's "? Waits for your approval" and run state `waiting_approval` all remain (watched 20 s). "Approve" on the dead card removed it and sent nothing. Picture `wide-stop-during-approval-card-stays-and-list-says-waits.png`.
- **Severity:** high. **Fix.** **Status:** seen, offline Worker, wide. Do not count twice.

### SE-18 Sending to an archived agent restores it with no word before or after
- **Where:** the chat of an archived agent (reached from the "Archived" group, a link, search, or archived underneath an open chat).
- **What happens / expected:** the chat shows nothing about being archived; the box is the usual one; a message restores the one agent and starts a run. Its watches and schedules were ended at archiving and are not mentioned. Expected: the chat says it is archived and what sending will do.
- **Why:** `web/chat.tsx` uses `archived` only for the menu and `hasDesktop`; `deliver` calls `restoreAgents`.
- **Severity:** medium. **Product call.** Belongs with [chat/archiving.md](../chat/archiving.md).
- **Status:** seen, offline Worker (archived through the API under an open chat) and preview, wide.

### CO-1 A draft sent from one tab or device stays in other open tabs, survives their reload, and comes back everywhere once touched
- **Where:** two tabs, or a phone's installed app left open while the message is sent from a desktop.
- **What happens / expected:** tab B still shows the text after tab A sent it. Reload tab B: still there. (It also hides Stop, SE-6.) Edit one character in tab B: the old text is saved to the Worker and is adopted by every box opened afterwards. Expected: a sent draft is gone everywhere.
- **Reproduce:** open the agent in two tabs with the same draft (tab B opened after tab A saved); send from A; reload B. Picture `wide-draft-sent-from-other-tab-still-in-this-box-after-reload.png`.
- **Why:** the Worker forgets a sent draft by deleting the row, so `GET /drafts/<id>` answers `at: 0`; `newerDraft` only replaces the tab's copy when `remote.at > kept.at`; "sent" and "never existed" are the same answer. An open box also never re-reads.
- **Severity:** high (silently wrong state that spreads; leads to duplicate sends). **Fix** (a tombstone with a time, or a version).
- **Status:** seen, offline Worker, wide. (The preview behaves differently: its stand-in stores the empty draft with a time, so the stale copy is replaced on reload.)

### CO-2 Typing one character hides every next step
- **Where:** the dock, when the agent is at rest with suggested replies, "Ship", "Review", "Archive" or "Next *name* ›" showing.
- **What happens / expected:** the whole row disappears while the box holds anything, including a draft from another day or device. The owner who opens an agent that asks a question, with an old draft in the box, sees no replies at all. Expected: at most the "Next" button gives way.
- **Why:** `web/page.css`: `.dock:has(.field:not([data-empty])) .next { display: none; }` and `.next` is the wrapper of all next steps (`web/next-steps.tsx`).
- **Severity:** medium. **Product call.** Shared with [chat/next-steps.md](../chat/next-steps.md).
- **Status:** seen, preview, wide ("Pick a font for the headings": "Use Inter | Use Literata | Show me both | Ship | Review" showing; one "x" typed: the row's computed `display` is `none`; deleted: back).

### CO-3 Chips have no remove control, and a path chip looks like an attached file
- **Where:** the box, any chip.
- **What happens / expected:** a chip is removed only by Backspace twice (first selects) or select-and-delete. No ✕; on a phone the on-screen backspace is the only way. A file of the agent's picked with `@` and a file the owner uploaded both show a paperclip and a name. Expected: a visible way to remove, and two looks for two different things.
- **Why:** `MessageChipView` renders `Chip.Root` with icon and label only; `chip.kind === "comment" ? AddCommentIcon : AttachFileIcon` covers both `file` and `path`.
- **Severity:** medium (phone), low (look). **Fix.**
- **Status:** seen, both Workers, wide.

### CO-4 `@` starts the agent's machine on a keystroke
- **Where:** typing `@` at the start of a word in a chat whose sandbox is asleep.
- **What happens / expected:** the list says "Opening the agent's machine…" with no time limit and no cancel other than deleting the `@`; the sandbox is started (at the owner's cost, also when a member with prompt access types it). Expected: either a cached list, or a visible choice.
- **Why:** `web/suggestions.tsx` calls `listFiles()` whenever an `@` match opens; `src/sandbox.ts` `listFiles` "Wakes the sandbox"; `web/api.ts` `files` has "No time limit".
- **Severity:** medium. **Product call.**
- **Status:** read; in the offline Worker the list shows the no-sandbox message, in the preview an invented list.

### CO-5 `/stop` is "Stop it and its agents"; `/archive` and `/stop` run on one Enter; an unmatched `/word` is sent to the agent
- **Where:** `/` at the start of the box.
- **What happens / expected:** `/st` Enter while working stops the agent as a whole and every agent below it, removes schedules and watches and shuts sandboxes down, with no confirmation (and, per SE-1, discards waiting messages). `/ar` Enter archives the family. `/rem` Enter (no match, list closed) sends "/rem" to the agent. Expected: destructive commands confirm or are named for what they do; unknown commands are not messages.
- **Why:** `commands = items.map(...)` reuses the menu's items by `name`; `Suggestions` runs `item.command.run()` on pick; with no match the composer's Enter submits.
- **Severity:** medium. **Product call.**
- **Status:** list contents seen at rest and while working (offline Worker, wide); running `/stop` and `/archive` from the box read only.

### CO-6 ⌘/Ctrl+Enter does nothing on a desktop, is the only key that sends on touch, and the comment field in Changes uses the opposite rule
- **Where:** the box; the "Comment on this line" field.
- **What happens / expected:** pointer: Enter sends, ⌘/Ctrl+Enter is ignored. Touch: Enter is a new line, ⌘/Ctrl+Enter sends. Changes' comment field on a desktop: Enter is a new line, ⌘/Ctrl+Enter adds. A tablet with a keyboard gets the touch rule; a touch-screen laptop the pointer rule; the pointer kind is read once at load. Expected: ⌘/Ctrl+Enter sends everywhere (it is the one chord that is never a new line).
- **Why:** `submitShortcut={touch.matches ? "mod-enter" : "enter"}`; `editor.js`: `submitShortcut === 'enter' ? !event.ctrlKey && !event.metaKey : mod`; `web/diff.tsx` `CommentForm`.
- **Severity:** low. **Fix.**
- **Status:** seen, wide and narrow (preview).

### CO-7 "Quote answer" quotes the whole answer, with no sign of its size
- **Where:** the ↩ under an answer.
- **What happens / expected:** a chip showing 80 characters stands for the entire answer, however long; the sent message carries all of it as `>` lines. No way to quote a selection. Expected: quote the selection when there is one, and show how much is quoted.
- **Why:** `web/chat.tsx` `quote(text)` with `row.text`.
- **Severity:** low. **Product call.**
- **Status:** seen, preview, wide.

### CO-8 A line comment added on a phone lands in a box that is not on screen, and its "Added to your message" note outlives the chip
- **Where:** Changes on a narrow page; the note under a commented line on any page.
- **What happens / expected:** on narrow, Changes covers the chat, so the chip is added unseen; the owner has to go back to find and send it. On wide the caret is not moved to the box. Deleting the chip leaves "Added to your message: …" under the line; a reload removes the note and keeps the chip. Expected: the note and the chip agree, and the comment is visibly on its way somewhere.
- **Why:** `comment` in `web/chat.tsx` inserts without `focus()`; `made` in `web/diff.tsx` is local state.
- **Severity:** medium (narrow), low (note). **Fix.** Shared with [chat/changes.md](../chat/changes.md).
- **Status:** note outliving the chip seen (preview, wide); the narrow case read.

### CO-9 The owner's own bubble shows what chips produced as raw Markdown
- **Where:** a sent message that had a quote, a path or a line comment.
- **What happens / expected:** `**42 tests**` with its asterisks inside the quotation, `` `src/alerts.test.ts` `` with its backticks, ``On `src/alerts.ts` line 2 before the change:`` likewise. The agent's answers are rendered; the owner's messages are not. Expected: what was a chip in the box still reads as one thing in the bubble.
- **Why:** `Said` renders `quotesOf(text)` as `<p>` and `<blockquote>` of plain text.
- **Severity:** low. **Product call.** Shared with [chat/transcript.md](../chat/transcript.md).
- **Status:** seen, preview, both sizes. Picture `wide-sent-quote-and-path-show-raw-markdown-in-own-bubble.png`.

### CO-10 Nothing shows the state of a draft or an upload
- **Where:** the box.
- **What happens / expected:** no sign that a draft is saved or not (saving fails silently offline), that it was adopted from another device and replaced what this tab had, or that two devices hold different drafts. An upload abandoned by leaving the chat or reloading just loses its chip. The list does not mark agents that have a draft. Expected: at least "not saved" when offline, and a mark for agents with unsent text.
- **Why:** `save` swallows failures; `storeDraft` drops uploading chips (`withoutUploads`); the unmount effect aborts uploads.
- **Severity:** medium. **Product call.**
- **Status:** silent offline save and its retry on "online" seen; abandoned upload read.

### CO-11 Last writer wins between devices, by each device's own clock
- **Where:** the same agent's box open on two devices.
- **What happens / expected:** whichever saved with the later local time replaces the other's whole draft on the Worker; a device whose clock is ahead always wins; no merge, no warning. Expected: at least no silent loss of the older text.
- **Why:** `at: Date.now()` in `storeDraft`; `keepDraft`'s `WHERE excluded.at >= drafts.at`; `newerDraft`'s `remote.at <= kept.at`.
- **Severity:** low. **Product call.**
- **Status:** two tabs seen (same clock); skewed clocks read.

### CO-12 The 25 MB refusal names the file twice; a file dropped beside the box is not taken
- **Where:** the notice above the box; the conversation area.
- **What happens / expected:** "big.bin: big.bin is larger than 25 MB". A drop on the conversation is not handled by the page (the box's rounded field is the only target). Expected: one name; the whole chat as a drop target.
- **Why:** `attach` prefixes `file.name` to the Worker's error, which already contains the name; only `Composer.InputGroup` listens for drops.
- **Severity:** low. **Fix.**
- **Status:** notice seen (picture `wide-file-over-25mb-notice-names-file-twice.png`). Drop outside: the synthetic event was not prevented; a real browser's reaction not seen.

### CO-13 Files stay on the Worker when their chip or draft is removed
- **Where:** attach, then delete the chip or never send.
- **What happens / expected:** the file was uploaded when the chip appeared and nothing deletes it. Expected: unsent uploads are cleaned up.
- **Why:** no delete call exists in `web/`; `uploadFile` registers the file at once.
- **Severity:** low. **Product call.**
- **Status:** read only.

### CO-14 In the development build a draft from another device does not appear until the tab is reloaded
- **Where:** `npm run dev:offline` only.
- **What happens:** the new tab's storage gets the Worker's draft but the box stays empty; reload shows it. The production build adopts at once.
- **Why:** `MessageBox`'s adopting effect runs twice under React strict mode; the first run writes the tab's copy and is cancelled (`isCurrent = false`), the second finds nothing newer. The write in `newerDraft` happens before the caller decides whether to use the result.
- **Severity:** low (development only, but it makes the offline Worker misleading for this feature, and the same write-before-use applies when a box is left before the answer returns). **Fix.**
- **Status:** seen in both.

## State machines

Additions and corrections to P4, P5, P6 and P7 of [state-machines.md](../state-machines.md), and M10.

### P4 ★ A message on its way (rewritten from the hands-on pass)
- **Where:** `web/message-box.tsx` (`message`, `failed`, `tried`), `web/sending.ts` (`sending[]`, `last`, `DELIVERED_MS`, `hasArrived`), `web/draft.ts` (`flying`, `leaving`, `held`), `web/chat.tsx` (`post`, `busy` at the press, `onTheirWay`, `stop`), and on the Worker the agent's inbox (`live.queued`).
- **States of one message:** in the box; leaving and waiting behind an earlier send; leaving, request out; delivered and guarded (page's copy kept 4 s, hidden while the conversation shows the same text); started a run; waiting as a steer; waiting as a follow-up; taken; withdrawn into this box; withdrawn into another tab's box; withdrawn and gone; failed and back in the box (with or without having reached the Worker); restored into the box by a reload (with or without having reached the Worker).
- **Made from:** four stores that do not share an identity for the message. The box (React state). The chat screen's `sending` list (key, text, `since`), which dies when the chat is left. The tab's storage (`leaving`: content without key). The conversation (entries and `queued`: text without key). They are joined by comparing text.
- **Moves on:** the press; the previous send ending; the Worker's answer; the live link drawing; the 4 s timer; Stop here or anywhere; a reload; leaving the chat.
- **Combinations nobody chose:** delivered + back in the box + "Can't reach the server." (SE-11); delivered + restored by reload (SE-5); withdrawn + still "Sending…" (SE-12); in flight + invisible (SE-13); in flight + run stopped (SE-4); steer flag decided at the press against a state that changed by delivery (SE-10); withdrawn with nobody to receive it (SE-1, SE-2).

### P5 The Send / Stop button (confirmed, one addition)
- **Where:** `web/message-box.tsx`.
- **States:** Send greyed (empty, spaces only, or a file uploading); Send; Send greyed and held for 0.7 s after a press; Stop (chat believes busy, box empty, not held); Stop greyed with the box read-only while a stop request is out.
- **Made from:** `message.length === 0`, `text === ""`, `uploading(message)`, `hasJustSent` (timer), `onStop !== undefined` (which is `busy` in the chat, itself from the live link or, before it answers, the list's `running`), `pending`.
- **Smells:** the destructive and the constructive action share one place and swap on a timer and on the box's emptiness; "busy" has two sources that disagree about `waiting_approval`; the box being non-empty for any reason removes Stop.

### P6 Draft sync (confirmed, with the missing state)
- **Where:** `web/draft.ts`, `src/control.ts` (`drafts` table).
- **States per draft per tab:** absent; in the tab, unsaved; saved; held (a send is in flight); leaving; adopted from the Worker (only at the moment a box opens, only if untouched). **Missing state:** "sent or cleared elsewhere". The Worker represents it as no row (`at: 0`), which an open or reloaded tab reads as "nothing newer", so the tab's copy lives on (CO-1).
- **Smells:** absence carries no time; timestamps come from each device's clock; adoption happens once per box and writes the tab's copy before the caller accepts it (CO-14); failures are silent; the saved flag is the only thing a sign-out consults when deciding what to drop from the tab.

### P7 An attachment (confirmed, with what happens after sending)
- **Where:** `web/message-box.tsx` `attach`, `web/uploads.ts`, the Worker's files.
- **States:** chip uploading (not in the draft; Send greyed); uploaded (in the draft with its file id); failed (chip removed, notice); abandoned (chip deleted, or the box unmounted: upload aborted, no notice); sent (bound to the agent, shown on the bubble); withdrawn by Stop (**the file is detached from the returned text**, SE-3); orphaned on the Worker (chip or draft removed after upload, CO-13).

### P23 Steer or queue, as the page decides it (new)
- **Where:** `web/chat.tsx` (`busy`, `post(message, busy, true)`, `send={(text, key) => post(…, false, false)}` for next steps), `src/agent.ts` `deliver` (`whenBusy`).
- **States of the decision:** steer (page believed busy at the press); do not steer (page believed at rest, or the sender is a next step or list answer). Crossed with the agent's real state at delivery: at rest (either flag starts a run) or busy (steer → "Sending to the running agent"; not steer → "Queued").
- **Smells:** the flag is a guess about the future made from a possibly stale view (the list's 5 s, a cut-off chat), frozen into the request; the Worker could decide at delivery and does not. Two visible labels result that the owner cannot predict (SE-10).

### M10 Message delivery to a busy agent (additions)
- A steer is taken only at a gap between the model's steps; behind a parked tool (an approval, a child with `wait=true`) it waits as long as the tool does (SE-9).
- A steer not taken when the answer ends starts the next turn of the same run (seen): for the owner a steer and a follow-up then behave the same, under different labels.
- Withdrawal has no record: who withdrew, what, and whose it was are known only to a page that happened to hold `live.queued` at the press (SE-2, SE-16).
- A stopped run's partial answer is committed as an entry (seen), unmarked (SE-8).

## Corrections

- **foundations/turn-model.md, "Stop": "the turn's partial answer is lost".** Seen otherwise in the offline Worker: an answer stopped at word 205 of 400 stayed in the conversation as an answer, with a time, and survived a reload. (The stand-in model streams text deltas like the real provider; whether a real model's partial answer is kept in every case was not seen.)
- **foundations/turn-model.md, "Which senders steer: the page's message box always steers a working agent"; glossary *Steer* ("In the page every message sent to a working agent is a steer") and *Queue* ("in practice queued messages come from other interfaces"); goal.md "The message box steers a working agent".** True only when the page already believes the agent is busy at the press. A message pressed before the page learns that a run started (two quick messages, a wake) is delivered as a follow-up and shows "Queued". Seen.
- **foundations/turn-model.md, "The page puts the withdrawn messages this person wrote back into the message box".** Only the page that pressed the Stop button, only as plain text, and without attachments. "Stop it and its agents" from the same page puts nothing back. For the owner, "this person wrote" means "has no routing line", which includes their Slack and CLI messages.
- **foundations/turn-model.md, "Slack thread replies queue".** `src/index.ts` passes `steer: command.steer` from the Slack command, so a Slack reply can steer; left to [interfaces/slack.md](../interfaces/slack.md) to settle.
- **foundations/turn-model.md, open question "What exactly 'at its next step' means for a steer".** In the offline Worker, steers sent during one streamed answer were not read until that answer ended; then each started a turn of its own inside the same run.
- **foundations/navigation.md, "A message being sent | the tab ('leaving') | Survives reload: yes: it reappears in the box".** It reappears whether or not it was delivered, and is then saved to the Worker as a draft, so "follows to another device: no" stops being true after the reload.
- **foundations/navigation.md, "Drafts … Follows to another device: yes; adopted on opening a box that has not been touched".** Add: a draft *sent or cleared* on one device does not leave an already-open tab on another, even across that tab's reload (CO-1).
- **state-machines.md P4, "failed … the same key is reused if resent unchanged".** Correct, and the key is also lost on reload and on any edit; see SE-5, SE-11. **P4, "withdrawn by Stop (text returned to the box)":** see the turn-model correction above.
- **state-machines.md P5, "either disabled while an action is pending".** In a chat only Stop is ever pending (a chat's send does not use the pending flag); the box is also read-only for that time. On the new-agent screen Send is disabled and the box read-only while the agent is being started.
- **glossary *Sending….* "Messages are delivered one at a time in the order sent".** In the order sent *from one visit to the chat*. Leaving and returning starts a new chain (SE-13).
- **glossary *Withdrawn*: "removed from the conversation and, if this person wrote it, put back in the message box".** As the turn-model correction.
- **foundations/agent-states.md, the table row "Run stopped with Stop | Chat (page): nothing".** The chat shows the cut answer as an ordinary answer and any tool call as "stopped"; "nothing" is right only for "nothing says the run was stopped".
- **README / goal.md, "⌘Enter".** With a pointer ⌘/Ctrl+Enter does not send (it does nothing). It sends only with touch.
