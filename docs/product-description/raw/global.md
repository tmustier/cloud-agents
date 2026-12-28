# Raw findings: global (palette, shortcuts, notifications)

From [global/palette-and-shortcuts.md](../global/palette-and-shortcuts.md) and [global/notifications.md](../global/notifications.md). "Preview" is `node scripts/preview-page.mjs`; "offline" is `npm run dev:offline`. Sizes are 1440×900 (wide) and 390×844 (narrow). The browser was Chrome on Linux, so keys were Ctrl and Alt.

## Triage candidates

### G-1 "Next agent in the list" and "Previous agent in the list" do nothing

- **Where met:** the palette's Actions on a wide page; Ctrl+Alt+↓ / ↑ (⌃⌥↓ / ↑ on a Mac).
- **What happens / expected:** the palette closes, or the key is taken, and the page stays on the same agent. Expected: the chat of the row below or above opens.
- **Reproduce:** preview, wide, open any agent, Ctrl+K, type "next agent", Enter. Or press Ctrl+Alt+↓ with focus on the page.
- **Why:** `web/palette.tsx` `step()` selects `.list li > a`. Rows are `li > div.row > a` since commit `1389296` (swipeable rows), so the list of rows is empty and `row?.click()` does nothing. `origin/main` has the same line.
- **Severity:** high (two commands and two of the five shortcuts are dead, silently).
- **Kind:** fix.
- **Status:** seen, preview, wide ([picture](../pictures/global/wide-next-agent-does-nothing.png)).

### G-2 A `/` text that is not a command is sent to the agent and starts a run

- **Where met:** the chat's message box.
- **What happens / expected:** `/stop` typed at an agent at rest, `/desktop`, `/new`, `/changes` (commands the palette has and `/` does not), a misspelt command, or any command after Escape closed the list: Enter sends the text to the agent as a message. It starts a run, costs money, clears a pending question, and the agent answers the text. Expected: something that looks like a command is not sent, or the box says it is not a command.
- **Reproduce:** preview, wide, open "overnight-devloop", type `/stop`, Enter. Or type `/`, Escape, `us`, Enter.
- **Why:** `web/suggestions.tsx` only offers matches (`name.startsWith(query)`); with no match, or after the list is dismissed, the composer's Enter is the ordinary send. `stop` is in `commands` only while busy, `compact` only at rest (`web/chat.tsx` `ownItems`).
- **Severity:** high (one action silently doing something different from what was meant; a run is started).
- **Kind:** fix or product call (what an unknown `/word` should do).
- **Status:** seen, preview, wide ([picture](../pictures/global/wide-slash-escape-then-enter-sends-it.png)).

### G-3 With the bell on anywhere, Slack is told nothing, on the push service's word alone

- **Where met:** any owner who turned the bell on on one device (say a laptop) and relies on Slack on another (the phone).
- **What happens / expected:** a push counts as "delivered" when the push service accepts it, which it does for a closed laptop (it keeps the message a day). The Worker then skips Slack. The owner's phone gets nothing: no question, no failure, no approval. With Slack go its "Approve" and "Refuse" buttons and the thread whose replies reach the agent; `alert_owner`'s description still tells the agent "through Slack. Their reply reaches you". Expected: being told does not depend on which device happened to have the bell on, or the owner chooses.
- **Reproduce:** read only. `test/owner-message.test.ts` "leaves Slack quiet when a signed-in device took all of it" states the rule.
- **Why:** `src/owner-message.ts` `tellOwner` returns before `slack()` when `notify()` is delivered and `inFull`; `src/control.ts` `#pushTo` sets delivered from `pushedBy(response.status)`; `src/web-push.ts` `KEPT_SECONDS = 86_400`. Added by commit `a80040b` ("Leave Slack quiet about what a signed-in device was notified of").
- **Severity:** high (affects every alert; an approval can wait its 24 hours unseen).
- **Kind:** product call.
- **Status:** read only.

### G-4 Archiving by shortcut, palette or `/archive` is immediate; the button beside it takes two presses

- **Where met:** a chat. ⇧⌘E / Ctrl+Shift+E; "Archive" in the palette; `/archive`; and the ⋯ menu's "Archive".
- **What happens / expected:** the family is archived at once and the page returns to the list. Schedules and watches end for good. The bar's archive icon, for the same act, needs a second press within 3 s. The shortcut fires with the cursor in an empty message box. Expected: one rule for how deliberate archiving has to be.
- **Reproduce:** preview, wide, open "overnight-devloop" (it is asking a question), click the empty message box, Ctrl+Shift+E.
- **Why:** `web/chat.tsx` `ownItems` `archive` runs `api.archive` directly; `web/archive-button.tsx` arms first; `web/shortcuts.ts` `mayAct` allows "empty message".
- **Severity:** medium.
- **Kind:** product call.
- **Status:** seen, preview, wide.

### G-5 Turning the bell on fails, and a reload turns it on

- **Where met:** the bell's popover.
- **What happens / expected:** "Turn on" answers "The first notification could not be sent: A push service did not answer" and the bell stays off. After a reload the bell is blue and says "This device gets a notification…". Expected: off stays off until the owner turns it on, or the failure is retried visibly.
- **Reproduce:** offline, wide, bell, "Turn on", allow. Reload.
- **Why:** `src/control.ts` `addPushDevice` removes the device when the first push fails, but the browser keeps its subscription; `web/notifications.tsx` `renew` (run by `useNotificationsWhileSignedIn` on each signed-in load) re-adds any existing subscription with `isQuiet`, which skips the first push.
- **Severity:** medium.
- **Kind:** fix.
- **Status:** seen, offline, wide ([before](../pictures/global/wide-bell-first-notification-failed.png), [after](../pictures/global/wide-bell-on-after-reload-though-turning-on-failed.png)).

### G-6 `alert_owner`'s notification shows the last paragraph, though the agent is told to put the main point first

- **Where met:** a web push from `alert_owner`.
- **What happens / expected:** the body is the message's last paragraph unless the first paragraph is entirely bold. Expected: the first paragraph, as the tool's own instruction ("the main point first") implies.
- **Reproduce:** read only; `test/web-push.test.ts` "is the headline, or else the end of the message".
- **Why:** `src/web-push.ts` `pushedWords` was written for `outcomeAlert` (bold status line first, the question at the end) and `src/control.ts` `#alert` uses it for `alert_owner` too.
- **Severity:** medium.
- **Kind:** fix.
- **Status:** read only.

### G-7 Notifications are never withdrawn

- **Where met:** the phone's notification tray.
- **What happens / expected:** an approval decided on the desktop, a question answered, an approval expired, an agent read on another device after the 15 s, an agent that ran again: the notification stays until dismissed by hand. Expected: a notification about something that no longer waits goes away, or says so.
- **Reproduce:** read only.
- **Why:** `web/public/notifications.js` only shows and opens; the only `close()` of shown notifications is `clear()` on sign-out in `web/notifications.tsx`. The Worker sends no "over" push.
- **Severity:** medium.
- **Kind:** product call.
- **Status:** read only.

### G-8 An approval's notification says a tool's name and nothing else, is sent once, and its failure is dropped

- **Where met:** web push for an approval.
- **What happens / expected:** body "Waits for your approval of superhuman_send_email": not to whom or what. If the push service and Slack both fail in a passing way, nothing retries and nothing records it. Expected: enough to decide whether to pick up the phone; a retry like a tell's.
- **Reproduce:** read only.
- **Why:** `src/control.ts` `#notify` (`words`), and `requestApproval` calls `this.#notify(...).catch(() => {})` once, on insert.
- **Severity:** medium.
- **Kind:** fix (retry) and product call (words).
- **Status:** read only.

### G-9 A question the judge was unsure about shows "?" and tells nobody

- **Where met:** any agent whose provider has no small model, or when the judge's request fails.
- **What happens / expected:** the row has "?", counts in "Needs you", and no push or Slack message is ever sent. Expected: what counts as needing the owner in the page is what they are told about, or the difference is shown.
- **Reproduce:** offline (its stand-in model cannot judge): start an agent; the row shows "?" with the answer's first line; no tell appears in the Worker's log after 15 s.
- **Why:** `src/outcome.ts` `tellAt`: `asks = run.needsAnswer && run.unsure !== true`.
- **Severity:** medium.
- **Kind:** product call.
- **Status:** seen, offline, wide (the absence of a tell, from the log).

### G-10 A device whose sign-in ran out gets "An agent has something for you. Sign in to see it." for everything, and still says "on"

- **Where met:** a phone that has not had the page open since its sign-in's end time.
- **What happens / expected:** every notification becomes the same hint with no agent and no reason, opening `/`; Slack is told as well. The bell on that device still reads "Notifications, on". How soon this happens is the length of the Cloudflare Access session (not read here). Expected: the owner knows their phone has been reduced to hints, or it is not.
- **Reproduce:** read only.
- **Why:** `src/control.ts` `#pushTo` (`until`), `SIGNED_OUT_PUSH`; `src/access.ts` `signedInUntil` (the token's `exp`); `web/notifications.tsx` `stateNow` asks only `hasPushDevice`.
- **Severity:** medium.
- **Kind:** product call.
- **Status:** read only.

### G-11 An approval and an `alert_owner` message notify while the owner is looking at that agent

- **Where met:** the chat open on the device that has the bell on.
- **What happens / expected:** the device notifies at once, with the approval card already on screen. Only a run's tell waits 15 s for "seen". Expected: one rule.
- **Reproduce:** read only.
- **Why:** `src/control.ts` `#notify` and `alertOwner` go straight to `#messageOwner`; only `alertUnlessSeen` checks `seen_through`. The service worker never asks whether a window is visible.
- **Severity:** low.
- **Kind:** product call.
- **Status:** read only.

### G-12 A second notification about the same agent replaces the first without alerting again

- **Where met:** two events for one agent before the first notification is dismissed (a question, then an approval).
- **What happens / expected:** by the web platform's rule a notification with the same tag and no `renotify` replaces silently: no sound, no vibration. Expected: a new event alerts.
- **Reproduce:** not reproduced.
- **Why:** `web/public/notifications.js` passes `tag: said.tag` and no `renotify`; `src/control.ts` `#push` sets `tag: agentId`.
- **Severity:** medium.
- **Kind:** fix.
- **Status:** read only (inference from the platform's rule).

### G-13 A failure's notification gives no reason

- **Where met:** web push for a failed run.
- **What happens / expected:** body "It stopped before it was done". Slack's message has the reason on the next line; the row says "Failed: *reason*". Expected: the reason.
- **Why:** `src/agent.ts` `#tellOwner` builds `outcomeAlert("It stopped before it was done", whyFailed(failure))`, whose bold first paragraph is all `pushedWords` keeps.
- **Severity:** low.
- **Kind:** fix.
- **Status:** read only.

### G-14 Three command surfaces hold three different sets, and no place lists the shortcuts

- **Where met:** the ⋯ menu (or bottom sheet), the `/` list, the palette.
- **What happens / expected:** `/` has exactly the menu's items. The palette has those plus "Show changed files", "Show its desktop", "New agent in *project*", "New agent", next, previous, "Usage of all agents", "Settings…". The Stop button, the model picker, filters, "Archive done" and approvals are in none. A shortcut is shown only beside its action in the palette, and only while that action is offered.
- **Why:** `web/chat.tsx` passes `commands` to the message box and `commands` plus three more to `useOffered`; `web/palette.tsx` `ALWAYS`.
- **Severity:** medium.
- **Kind:** product call.
- **Status:** seen, preview, wide.

### G-15 The palette's results show no state, owner, parent or reason, and can list one agent twice with two times

- **Where met:** "Recent agents", "Agents", "Said in".
- **What happens / expected:** a row is a name and a time. An agent that needs you, one that works, a child, another member's shared agent and an agent matched only by its repository all look alike. An agent matching by name and by what was said appears in both sections with different times (last change; the message's time).
- **Reproduce:** preview, wide, Ctrl+K, type "pull" or "weather".
- **Why:** `web/palette.tsx` `AgentResult` renders `agent.name` and `ago(at)`; `matching` in `clients/pi-roam/agent-groups.ts` searches five fields.
- **Severity:** medium.
- **Kind:** product call.
- **Status:** seen, preview, wide and narrow ([picture](../pictures/global/wide-palette-agents-and-said-in-preview.png)).

### G-16 One field, two matching rules

- **Where met:** the palette's field.
- **What happens / expected:** agents and actions match any substring ("erry" finds "ferry"); what was said matches whole words or their starts ("erry" finds nothing).
- **Reproduce:** offline: `GET /search?q=erry` is `[]`, `q=ferr` finds; the agent named "…ferry…" is found by "erry" in "Agents".
- **Why:** `matching` uses `includes`; `src/said.ts` `matchOf` builds FTS5 prefix terms.
- **Severity:** low.
- **Kind:** product call.
- **Status:** seen, offline.

### G-17 What is said in a run that is still going cannot be found

- **Where met:** searching for words of a message just sent, or of a long run's interim answers.
- **What happens / expected:** nothing found until the run ends.
- **Why:** `src/agent.ts` `#indexSaid` returns while `wake().active`.
- **Severity:** medium.
- **Kind:** fix or product call.
- **Status:** read only.

### G-18 One hit per agent; no stepping through matches; the word is not highlighted in the chat

- **Where met:** "Said in", and the chat it opens.
- **What happens / expected:** only the newest matching message of each agent is offered. The chat outlines the whole message. There is no search inside a conversation at all.
- **Why:** `src/said.ts` `search` groups by agent with `MAX(said.entry)`.
- **Severity:** medium.
- **Kind:** product call.
- **Status:** seen, preview and offline, wide.

### G-19 On a phone the palette opens only from the list

- **Where met:** narrow page inside a chat, Changes, Usage, Settings.
- **What happens / expected:** no magnifier there. To search, go back to the list first.
- **Why:** the only narrow trigger is in `web/agent-list.tsx`'s bar.
- **Severity:** low.
- **Kind:** product call.
- **Status:** seen, preview, narrow.

### G-20 ⌘K does nothing while a popover is open

- **Where met:** the bell's popover open (also any element with the dialog role).
- **What happens / expected:** the key is taken and nothing happens. Expected: the palette opens, or the key is left alone.
- **Why:** `web/shortcuts.ts` `focusOf` returns "dialog" for any `[role="dialog"]` in the document; `toRun` returns a no-op that still prevents the default.
- **Severity:** low.
- **Kind:** fix.
- **Status:** seen, preview, wide.

### G-21 A pressed notification changes the screen under an open dialog

- **Where met:** pressing a notification while the palette, Rename or another dialog is open in the page.
- **What happens / expected:** the chat behind changes; the dialog stays, now over a different agent (Rename would rename the new one's? not tested).
- **Why:** `web/notifications.tsx` `useNotificationPresses` calls `go(path)` unconditionally.
- **Severity:** low.
- **Kind:** fix.
- **Status:** seen, preview, wide (with the palette; by sending the page the service worker's message).

### G-22 The bell reads as an inbox and is a switch; "off" covers five states; no list of devices

- **Where met:** the list's bar.
- **What happens / expected:** a bell icon with no count that opens a one-button popover. Its label is "Notifications, off" for off, blocked, needs installing, unsupported and not yet known. Nothing lists the owner's devices or turns another one off. The words name three events; `alert_owner` and a failed restore also arrive.
- **Why:** `web/notifications.tsx` `Notifications`, `WORDS`.
- **Severity:** low.
- **Kind:** product call.
- **Status:** seen (off, on), read only (the other three).

### G-23 No count anywhere outside the page

- **Where met:** a background tab; the installed icon.
- **What happens / expected:** the tab's title is the open agent's name or "Agents"; no unread or needs-you count; no app badge. With the bell off there is no sign in a background tab that anything waits.
- **Why:** `web/main.tsx` sets `document.title` from the route only; no `setAppBadge`.
- **Severity:** medium.
- **Kind:** product call.
- **Status:** read only (title seen).

### G-24 A child the owner wrote to can need them but is never told

- **Where met:** a child agent after the owner sent it a message.
- **What happens / expected:** its runs are then owed: it becomes unread and shows "?". No tell is ever scheduled.
- **Why:** `src/outcome.ts` `tellAt` requires `!run.isChild`, and `src/agent.ts` passes `isChild: record.parentId !== undefined`, not "not owed".
- **Severity:** low.
- **Kind:** product call.
- **Status:** read only.

### G-25 Slack-only messages ignore the bell

- **Where met:** the daily Cloudflare cost message; job alerts.
- **What happens / expected:** Slack only, never a push, while everything else prefers the push and skips Slack.
- **Why:** `src/control.ts` `#tellCloudflareJump` and the job watches' `send` call `slackPostMessage` directly.
- **Severity:** low.
- **Kind:** product call.
- **Status:** read only.

### G-26 `alert_owner`'s failure names Slack only

- **Where met:** the agent's tool result, which it is asked to repeat to the owner.
- **What happens:** "Slack is not set up, so this did not reach your owner." Turning the bell on would also fix it; nothing says so. The tool's description says "through Slack".
- **Why:** `src/owner-message.ts` `eitherWay` prefers Slack's reason; `src/agent.ts` tool description.
- **Severity:** low (copy).
- **Kind:** fix.
- **Status:** seen, offline.

### G-27 "Recent agents" is "recently changed", with children and other people's agents

- **Where met:** the palette before typing.
- **What happens / expected:** five agents by `updatedAt`, so a child that just did something leads. Enter straight after ⌘K opens it. Expected by the heading: the ones the owner was in last.
- **Why:** `web/palette.tsx` `Results` `named`.
- **Severity:** low.
- **Kind:** product call.
- **Status:** seen, preview.

### G-28 Narrow: a palette label runs off the edge

- **Where met:** narrow palette, "Settings: sign-ins, keys, connections and secrets".
- **What happens:** cut at the dialog's edge with no ellipsis.
- **Severity:** low (cosmetic).
- **Kind:** fix.
- **Status:** seen, preview, narrow ([picture](../pictures/global/narrow-palette-settings-label-cut.png)).

### G-29 "New agent in *project*" is offered only for projects that already hold one of the owner's agents, and only after typing

- **Why:** `web/palette.tsx` `newInEach` builds the list from agents, and `Results` adds it only when the query is not empty.
- **Severity:** low.
- **Kind:** product call.
- **Status:** seen, preview (appears for "weather").

### G-30 Alt+Enter in the palette is swallowed

- **What happens / expected:** the search dialog's own "Alt+Enter opens the result in a new tab" never runs, because the page's "New agent" shortcut takes the key first and refuses it (a dialog is open).
- **Why:** `web/palette.tsx` `onKey` listens on `window` in the capture phase.
- **Severity:** low.
- **Kind:** fix.
- **Status:** read only.

## State machines

### The palette (P18 in state-machines.md)

- **Where:** `web/palette.tsx` (`palette` handle, `text`, `useSaid`'s `answer`), the `SearchDialog` of `@earendil-works/elanor-react`.
- **States:** closed; open, empty (recent agents and actions); open, typed, local results only (the 150 ms rest); open, searching (request out; the previous "Said in" rows still shown); open, answered; open, search failed (reason shown, not retried until the query changes).
- **Made from:** the dialog's open flag, `text`, and `answer = { query, found, problem }` compared with the current query (`isSearching = answer.query !== query`).
- **Moves on:** ⌘K, the trigger, the magnifier; typing; the timer; the fetch; Escape, ✕, outside press, choosing a result.
- **Smells:** "Said in" shows the previous query's rows under the new query's agents while searching. The route can change under an open palette (a notification press). Nothing is kept across closing.

### Which shortcuts act (the focus classes)

- **Where:** `web/shortcuts.ts` `focusOf`, `mayAct`, `maySearch`; `web/palette.tsx` `toRun`; `web/offered.ts`.
- **States:** the product of focus class {desktop, dialog, message, empty message, field, page} × {command offered now, not offered} × {first press, repeat} × {composing, not}. Outcomes: not intercepted; swallowed; run.
- **Made from:** `document.activeElement`, a document-wide query for `dialog[open], [role="dialog"]`, the text content of the focused box, and a module-level `offered` array that the mounted chat overwrites on every render and clears on unmount.
- **Smells:** "swallowed" is a third outcome nobody sees (the key is taken and nothing happens). "dialog" is true for any popover with that role, not only modal ones. Whether a key is the page's depends on what the chat offers at that instant, so the same press is the browser's a moment later. One typed character flips "empty message" to "message" and turns archive-at-once into nothing.

### Offered commands

- **Where:** `web/offered.ts` (one module-level list, one setter).
- **States:** none offered (list alone, new agent, Usage, Settings); the open chat's list, which itself varies with own/shared, busy/at rest, archived, in a project, on a runner, pinned.
- **Smells:** a single global slot: only one screen can offer; the last to render wins.

### A `/` command being typed

- **Where:** `web/suggestions.tsx`, the composer's suggestion match.
- **States:** no trigger; list open with matches; list open with none (nothing drawn); dismissed by Escape (the text stays and is now plain text); picked (text removed, command run).
- **Smells:** "dismissed" and "no match" are indistinguishable from an ordinary message, and Enter sends them (G-2).

### The bell on one device (P19 and M13 in state-machines.md)

- **Where:** `web/notifications.tsx` (`State`, `stateNow`, `renew`, `clear`), the browser's permission and push subscription, `src/control.ts` `push_devices` (`until`).
- **States, as the product of three facts:** browser permission {default, granted, denied}; browser subscription {none, exists}; the Worker's row for it {none, signed in (`until` in the future or null), signed out (`until` passed)}. The bell collapses them to: none, install, blocked, off, on, and "not yet known".
- **Moves on:** "Turn on" (permission → subscribe → row → first push; row removed if that push fails); "Turn off for this device" (row removed, then unsubscribed); every signed-in page load (`renew`: row re-added quietly if a subscription exists); the push service answering 404 or 410 (row removed); time passing `until`; the page finding itself signed out (shown notifications closed).
- **Combinations nobody chose:** subscription exists but no row (after a failed first push, or after the push service said "gone" wrongly): shown as "off", then silently "on" at the next load (G-5). Row signed out: shown as "on", gets hints only (G-10). Permission granted, no subscription: "off". Row exists for a browser whose permission was since revoked in the browser's settings: the Worker keeps sending until the push service says gone.
- **Correction to P19:** there is no "on elsewhere only" state; a device knows nothing of the others. "Turning on" is a disabled button, not a state of its own.

### One alert on its way to the owner

- **Where:** `src/owner-message.ts` `tellOwner`, `deliverToOwner`; `src/control.ts` `#messageOwner`, `#pushTo`, `alertUnlessSeen` (`told_through`); `src/outcome.ts` `tellAt`, `afterTelling` (`tellAt`, `tellTries`); `src/agent.ts` `#tellOwner`, `toldInputs`.
- **States for a run's tell:** not to be told; due at `tellAt`; dropped (seen, told elsewhere, outcome replaced); delivered by push in full; delivered in Slack; unavailable (counts as done: nothing will reach them and nothing retries); failed (retry at 1, 2, 4 … 60 min, no last try).
- **States for an approval or `alert_owner`:** sent by push; sent in Slack; not sent. One attempt.
- **Made from:** `outcome.tellAt` and `tellTries` on the agent, `seen_through` and `told_through` on the row, the per-device results of one round of pushes, Slack's answer.
- **Smells:** "delivered" is the push service's acceptance. "unavailable" ends a tell for good although the owner was not reached. Three kinds of event share one sender and have three different retry rules. Nothing anywhere shows the owner or the agent's row "was told / could not be told".

## Corrections

Checked against the glossary and foundations as they stood after "docs: revise foundations after the Slack document" (`726e227`), which had already fixed push-or-Slack and "Refuse".

- **glossary.md, "Alert":** also sent, through the same door, when an agent's files cannot be restored (`src/agent.ts` `#filesRestored`), not only for an approval, a tell and `alert_owner`. "Took" there means the push service accepted the message; worth saying, since everything else follows from it.
- **glossary.md, "Tell":** "Children's runs are never told" is narrower than *owed*: a child the owner wrote to is owed, can be unread and need them, and is still never told (`isChild` is "has a parent"). And "Retries…" holds only for a passing failure: when nothing can take it (no device and no Slack) the tell ends for good at the first try.
- **foundations/agent-states.md, "Asked a question" row, and turn-model.md:** an *unsure* verdict shows "?" like a question and is never told (already in turn-model's table as "Judge unavailable … Told: no"; the agent-states row does not say it).
- **state-machines.md P19:** "on elsewhere only" does not exist; a device knows nothing of the others. The bell's states are none, install, blocked, off, on, and unknown while looking; "turning on" is a disabled button. **M13:** add "subscribed in the browser but unknown to the Worker", which the next page load turns back on (G-5), and that "signed out" still shows as on.
- **foundations/navigation.md, "Narrow has the search magnifier in the bar; wide has ⌘K and the search field":** ⌘K / Ctrl+K works at any width with a keyboard, and the magnifier is in the list's bar only, not in every screen's bar.
- **foundations/navigation.md, "On wide, clicking another agent while one is open replaces the history entry":** true of a row in the list only. Opening an agent from the palette or from a pressed notification always adds an entry, on wide too (`go(path)` without the replace flag).
- **foundations/objects.md, limits table:** add the push's limit beside Slack's: at most 900 characters, the status line or else the last paragraph (`src/web-push.ts` `MOST_PUSHED`, `pushedWords`).
