# Raw: phone and desktop

From the drafting of [cross-cutting/phone-and-desktop.md](../cross-cutting/phone-and-desktop.md). Source commit `503c472`. To be folded into the `interrupts` cluster's raw file.

How things were seen. "Preview" is `node scripts/preview-page.mjs 4173`. "Stress preview" is a copy of that script run from `/tmp` on port 4174 with one more invented family: an agent "Rewrite the onboarding emails for the Australian and New Zealand markets before the March campaign" (branch `onboarding-emails-australia-new-zealand-march`, a 120-character status line, three 60-character replies, two portals, two watches, two schedules, an approval with a long tool name, a long address, a nested object and a 40-paragraph body, an answer with a nine-column table and a long code line) and its child "Check every link in the onboarding emails against the staging site and the production site". "Offline" is `npm run dev:offline`. "Touch 390" is Chrome with `agent-browser set device "iPhone 14"`: 390×844, `pointer: coarse`, `hover: none`, touch events, an iPhone user agent. "390" is `agent-browser set viewport 390 844 2` (a mouse). "1440" and "1000" are a mouse at 1440×900 and 1000×800. "Dispatched" means the swipe or drag was made by sending `TouchEvent`s or `PointerEvent`s from `agent-browser eval`, not by a finger. Pictures are in `pictures/phone-and-desktop/`.

Overlaps with other clusters are named in each entry so they can be merged: `raw/global.md` G-1; `raw/header.md` H-9, H-13, H-14, H-15, H-17, H-21, H-22.

## Triage candidates

### PD-1. The round "+" covers what is under it and takes its presses: a row's time, "Archive done", a swiped row's "Archive"
- **Where the owner meets it:** the list on a narrow page, at the bottom right.
- **What happens / expected:** the 56×56 px "+" floats over the rows, 16 px from the right and bottom. The row under it shows "m" for "2m" and loses the end of its status line. When a resting fold is at that height the middle of "Archive done" is under it. When a row at that height is swiped left, "Archive" (306 to 390 px across) is under the "+" (318 to 374 px), in the same blue, so the word is not visible at all, and a press there opens "New agent". Only the last rows of the list can be scrolled clear (88 px of room is left under them). Expected: nothing pressable under a floating button, or the button moves out of the way.
- **Reproduce:** preview, touch 390, `/`. (a) Look at the row behind "+". (b) Scroll the list by 420 px: "2 done … Archive done" of "website" is under it. (c) Scroll so that "Trains to Lisbon" is at the height of "+", swipe it left: "Pin" shows and "+" sits where "Archive" is; `document.elementFromPoint` at the centre of "Archive" returns the "+" icon.
- **Why:** `web/page.css` `.new { position: absolute; inset: auto 16px calc(16px + env(safe-area-inset-bottom)) auto }` inside `.list { position: relative }`; `.list > .scroll { padding-block-end: calc(88px + …) }` only helps at the end; `web/agent-list.tsx` draws the button after the scroller.
- **Severity:** medium (a press does something else than what is under the finger; recoverable).
- **Decision:** fix or product call (where "new agent" lives on a phone).
- **Status:** seen, preview, touch 390; (c) with a dispatched swipe. Pictures `390-round-plus-over-archive-done.png`, `390-round-plus-over-archive-of-a-swiped-row.png`, `390-long-branch-hides-the-question-child-row-cut-plus-over-time.png`.

### PD-2. On a phone "Ship" and "Review" are off the right edge whenever the agent offers three replies
- **Where:** the next steps above the message box, narrow.
- **What happens / expected:** the row is one line that scrolls sideways with its scrollbar hidden and its last 20 px faded. With "Merge PR #12", "Show me the skipped tests", "Hold, not yet", the rule, "Ship", "Review" the content is 673 px in a 390 px window: the third reply starts at 360 px and shows as "Ho", "Ship" starts at 489 px and "Review" at 555 px. With three 60-character replies each pill is 304 px and only the first is in view. On wide the row wraps and everything shows. Expected: the owner can see every next step that is on offer, or at least that there are more.
- **Reproduce:** preview, touch 390, open "overnight-devloop", wait for the replies.
- **Why:** `web/page.css` `.steps { overflow-x: auto; scrollbar-width: none; mask-image: linear-gradient(to right, #000 calc(100% - 20px), transparent) }`, undone only in `@media (width >= 860px)`; `web/next-steps.tsx` puts replies first.
- **Severity:** medium.
- **Decision:** product call.
- **Status:** seen, preview and stress preview, touch 390 (`390-next-steps-ship-review-off-screen-and-title-line-cut.png`, `390-long-approval-chips-and-cut-reply.png`).

### PD-3. A swipe back under an open Rename, share or move dialog leaves the chat and discards the dialog
- **Where:** a chat on a narrow page with touch, with one of the three dialogs open.
- **What happens / expected:** a swipe from left to right that starts on the dimmed area around the dialog (or on the dialog outside its field) drags the chat away under the dialog, shows the list, and on release goes back to the list; the dialog and what was typed in it are gone. Expected: a modal dialog takes the gesture or blocks it, as the bottom sheet and the palette do.
- **Reproduce:** preview, touch 390, open "Trains to Lisbon", ⋯, "Rename", then swipe right from (60, 60) to (330, 60).
- **Why:** `web/swipe-back.ts` `NOT_FROM` is `.field, .desktop .screen, [role='dialog'], input, textarea, [data-base-ui-swipe-ignore]`. Rename (`web/chat.tsx`), share (`web/sharing.tsx`) and move (`web/project-move.tsx`) are native `<dialog>` elements, which carry no `role` attribute, and they are inside the chat's `<section>`, so `screen.contains(target)` holds for the dialog and its backdrop.
- **Severity:** medium (loses what was typed in the dialog; a gesture acts through a modal).
- **Decision:** fix.
- **Status:** seen for Rename, preview, touch 390, dispatched swipe (`390-swipe-back-under-open-rename-dialog.png`). Read for share and move.

### PD-4. On a wide page "Mark as unread" and archiving from the chat leave the owner on "New agent" with the cursor in the task box
- **Where:** the ⋯ menu's "Mark as unread"; the bar's Archive; the menu's "Archive"; "Archive" in the next steps when no other agent has news.
- **What happens / expected:** each ends by going to `/`. On narrow that is the list. On wide `/` shows "New agent" beside the list with the cursor in "Describe a task", so the next keys typed start a new agent's task. "Mark as unread" also adds a history entry (so Back reopens the agent and marks it read again; that half is raw/header.md H-6). Expected: on wide the owner stays somewhere neutral, or on the next agent.
- **Reproduce:** preview, 1440, open "Notes on the launch", ⋯, "Mark as unread". The address is `/`, the right side is "New agent", `document.activeElement` is the task box.
- **Why:** `web/chat.tsx` (`go("/")` in the `unread` item; `toList()` in `archive`); `web/main.tsx` draws `NewAgent` for every address that is not a chat, Usage or Settings; `web/new-agent.tsx` passes `focused` to its `MessageBox`.
- **Severity:** medium.
- **Decision:** product call (what `/` is on a wide page).
- **Status:** seen, preview, 1440.

### PD-5. A long branch name pushes the question out of a row's line; the whole line is a hover title only
- **Where:** the list, both layouts.
- **What happens / expected:** the line under a name is the landing label, then " · ", then the status line, cut to one line. With the branch `onboarding-emails-australia-new-zealand-march` the row reads "On onboarding-emails-australia-new-zealand-marc…" at 390 px and "On onboarding-emails-australia-ne…" in the 300 px list at 1440; "Asks whether to send the three drafts…" is not visible at all, though the row has the "?" mark. The full text is the line's `title`, which a mouse shows on hover and touch never shows. Expected: what the agent asks is what survives a cut.
- **Reproduce:** stress preview, `/`, the row "Rewrite the onboarding emails…", at 390 and at 1440.
- **Why:** `web/agent-list.tsx` `Row` (`parts`: whose, stage, line, in that order; `title={parts.map(…).join(" · ")}`); `web/page.css` `.name, .line { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }`; `clients/pi-roam/agent-landing.ts` writes "On *branch*, not merged".
- **Severity:** medium.
- **Decision:** product call.
- **Status:** seen, stress preview, touch 390 and 1440 (`390-long-branch-hides-the-question-child-row-cut-plus-over-time.png`, `1440-list-300px-long-name-and-branch-hide-the-status-line.png`).

### PD-6. Without touch there is no way to mark an agent read without opening it, and none to pin, archive or restore from the list
- **Where:** the list with a mouse or keyboard: every desktop, and a narrow window on a computer.
- **What happens / expected:** "Read", "Unread", "Pin", "Unpin", "Archive" and "Restore" for a row exist only behind swipes, and the swipes listen to touch events only. With a mouse, "Unread", "Pin" and "Archive" are in the chat's ⋯ menu after opening the agent (which marks it read); "Read" has no other form at all; "Restore" needs the archived agent opened. A narrow window with a mouse has the phone's layout and no row actions. Expected: the same actions by some other means where there is no touch.
- **Reproduce:** preview, 1440 or 390 (mouse), `/`: drag a row sideways with the mouse; nothing. Right-click, hover: nothing.
- **Why:** `web/swipe.ts` `followSwipes` listens to `touchstart`, `touchmove`, `touchend`, `touchcancel`; `web/agent-list.tsx` `Behind` is drawn only for the swiped row.
- **Severity:** medium.
- **Decision:** product call.
- **Status:** seen (absence), preview, 1440 and 390 with a mouse. That the swipes do work at 1440 with touch events: seen, dispatched.

### PD-7. On a wide page nothing opens Changes when the agent changed no files; on a narrow page the sheet always has "Changes"
- **Where:** the chat's bar.
- **What happens / expected:** the Changes button in the bar is drawn only when at least one file changed. The narrow sheet has a "Changes" door whatever the count (it leads to "It hasn't changed any files." or "Nothing recorded yet. …"). On wide the only ways are the palette's "Show changed files" or typing the address. Expected: the same reach on both.
- **Reproduce:** preview, 1440, open "Notes on the launch": the bar has "Desktop", "Archive", "More". At touch 390 the sheet has "Desktop" and "Changes".
- **Why:** `web/changes.tsx` `ChangesStat` returns `null` for a count of 0; `web/chat.tsx` draws the door unconditionally inside the narrow-only `Drawer`.
- **Severity:** low.
- **Decision:** fix.
- **Status:** seen, preview, 1440 and touch 390. (The vanishing stat itself is raw/header.md H-24.)

### PD-8. What Enter does follows the pointer, not the keyboard, and nothing on screen says which rule is in force
- **Where:** the message box, in a chat and on "New agent".
- **What happens / expected:** when the main pointer is a finger, Enter is a new line and only ⌘Enter (Ctrl+Enter off Apple machines) or the Send button sends; with a mouse Enter sends. A tablet with a keyboard case gets the phone's rule; a touch laptop gets the desktop's; the placeholder and the box look the same. In the emulated iPhone, Ctrl+Enter did nothing and Meta+Enter sent. The line-comment field in Changes uses ⌘/Ctrl+Enter on every device, the reverse of the message box with a mouse. Expected: the rule is visible, or follows whether a keyboard is being typed on.
- **Reproduce:** offline, touch 390, "+", type "First line", Enter (a new line), Ctrl+Enter (nothing), Meta+Enter (the agent starts). At 1440: Enter sends.
- **Why:** `web/message-box.tsx` `submitShortcut={touch.matches ? "mod-enter" : "enter"}` with `touch = matchMedia("(pointer: coarse)")`; which key "mod" is comes from the composer component; `web/diff.tsx` `CommentForm.onKeyDown`.
- **Severity:** medium (an inconsistency; on a tablet with a keyboard, Enter looks broken).
- **Decision:** product call.
- **Status:** seen, offline, touch 390 and 1440.

### PD-9. Between 860 and 1199 px the page is "wide" but Changes, Desktop and a portal replace the chat
- **Where:** a small laptop window, half a screen, a tablet in landscape.
- **What happens / expected:** the list stays, the chat is hidden, and the message box with it. A line comment is added to a box that is not on screen (raw/header.md H-9). There is no back button on the chat in this range, but Changes has "Back to the chat". At 1200 px and over the chat is beside it and the same "Back to the chat" arrow is shown although the chat is in view. Expected: one rule for "beside or instead", stated.
- **Reproduce:** preview, 1000×800, `/a/pull/changes`: `getComputedStyle('.agent > .chat').display` is `none`; at 1440 it is `flex` with columns 570 px and 570 px.
- **Why:** `web/page.css` `.agent[data-beside] > .chat { display: none }`, lifted only in `@media (width >= 1200px)`; the back buttons of `changes.tsx`, `desktop.tsx`, `portal.tsx` have no width class.
- **Severity:** low.
- **Decision:** product call.
- **Status:** seen, preview, 1000 and 1440.

### PD-10. The bottom sheet reopens by itself after the window has been wide
- **Where:** a window that crosses 860 px with the sheet open (a tablet turned, a window resized).
- **What happens / expected:** widening hides the sheet and its dimming, and no menu opens. Narrowing again, minutes later, opens the sheet with no press. Expected: closed stays closed.
- **Reproduce:** preview, 390, open "overnight-devloop", ⋯; resize to 1440×900 (sheet gone); resize to 390×844 (sheet open).
- **Why:** `web/chat.tsx`: `showMore` is state of `Chat`; the `Drawer.Root` is drawn only `{narrow && …}`, so the state outlives the drawer.
- **Severity:** low.
- **Decision:** fix.
- **Status:** seen, preview, 390 ↔ 1440.

### PD-11. A swiped-open row and a dragged "+" survive a change of layout
- **Where:** as PD-10.
- **What happens / expected:** (a) a row swiped left at 390 px is still slid aside with "Pin" and "Archive" showing in the 300 px list at 1440, until the next press. (b) A "+" being dragged when the window crosses 860 px disappears (each "+" exists on one layout only), but the drag continues: the group stays outlined, the whole page shows the "grabbing" cursor, and releasing anywhere, also over the chat, opens "New agent" in that project. Expected: both end when their control goes.
- **Reproduce:** (a) stress preview, touch 390, swipe "overnight-devloop" left, resize to 1440×900. (b) preview, touch 390, start dragging the round "+" over "weather-app" without releasing, resize to 1440×900, release at (700, 500): the address is `/new?project=p-app`.
- **Why:** (a) `web/agent-list.tsx` `swiped` state and `.row[data-open] > a { translate: … }` have no width condition. (b) `web/drag-new.ts` keeps `pointermove`, `pointerup`, `pointercancel` and `keydown` on `window` and `over` in a closure; nothing watches the button being hidden.
- **Severity:** low.
- **Decision:** fix.
- **Status:** seen, dispatched touch and pointer events (`1440-row-left-swiped-open-after-widening.png`).

### PD-12. A shared agent's row swipes open onto nothing
- **Where:** "Shared with you", with touch.
- **What happens / expected:** a left swipe on another member's agent is taken (the list does not scroll), the row does not follow the finger, and on release it slides 84 px left over an empty blue block with no button, until the next press; a press on a row within 400 ms of that does not open it. Expected: a row with no actions does not swipe.
- **Reproduce:** preview, touch 390, swipe "Why sign-ups dipped in March" left.
- **Why:** `web/agent-list.tsx` `useRowSwipes`: `goes` allows any leftward move (`by < 0`); `actsOf` returns `[]` for a shared agent, so on release `at < (-ACT_WIDTH * 0) / 2` is true and the row is set open; `web/page.css` `.row[data-open] > a { translate: -84px 0 }` applies whatever `data-acts` is; `.behind .mark` is the blue block.
- **Severity:** low.
- **Decision:** fix.
- **Status:** seen, preview, touch 390, dispatched swipe (`390-shared-row-swiped-left-opens-onto-nothing.png`).

### PD-13. On a phone a long name cannot be read in full anywhere, and the line under the name loses the model whenever the agent has changes
- **Where:** the chat's bar and the bottom sheet, narrow.
- **What happens / expected:** with the back button (44 px), Changes (73), Archive (44) and More (44) in the bar, the name and the line under it have 155 to 163 px: "Rewrite the onboarding …" and "477.3K/1M · $12.23 · O…". With a parent there are three cut lines: "Rewrite the onboarding …", "Check every link in…", "84K/1M · $1.27 · Opus …", and the bar is 64 px. Armed, the Archive pill is 107 px and the name has 92. The sheet repeats the name on one cut line. The row cuts it too and has no title for the name. Only the Rename field shows it whole. Expected: somewhere on a phone shows the name.
- **Reproduce:** stress preview, touch 390, `/a/stress` and `/a/stress-child`; ⋯ for the sheet.
- **Why:** `web/page.css` `.bar h1`, `.under`, `.title > .agent-link`, `.sheet .name`: all `white-space: nowrap; text-overflow: ellipsis`; `web/chat.tsx` bar order.
- **Severity:** low.
- **Decision:** product call. (The model lost from the line is raw/header.md H-13; the three meanings of the line H-15; its 16 px height H-14.)
- **Status:** seen, stress preview and preview, touch 390 (`390-title-bar-with-parent-three-cut-lines.png`, `390-archive-armed-squeezes-title.png`).

### PD-14. A reply of the permitted 60 characters does not fit its pill on either layout
- **Where:** the next steps.
- **What happens / expected:** a pill is at most `min(78vw, 420px)` wide and its text is one cut line. "Send all three drafts to marketing now and copy legal on them" (60 characters) reads "Send all three drafts to marketing now …" at 390 (304 px) and "…and copy legal on…" at 1440 (420 px). Pressing it puts the whole text in the box, which is the only way to read it. On wide three such replies take three lines above the box. Expected: the limit the judge is given and the room the page gives agree.
- **Reproduce:** stress preview, `/a/stress`, at 390 and 1440.
- **Why:** `web/page.css` `.step { max-inline-size: min(78vw, 420px); white-space: nowrap }`, `.gist`; `src/outcome.ts` allows 60 characters.
- **Severity:** low.
- **Decision:** fix.
- **Status:** seen, stress preview, touch 390 and 1440.

### PD-15. The touch rule for approval buttons also indents the summary of the arguments
- **Where:** a collapsed approval card above the list, with a finger as the main pointer.
- **What happens / expected:** "to: venue@example.com · subject: Saturday · body: …" starts 18 px to the right of the tool's name above it and of "Approve" below. With a mouse it is flush. Expected: flush.
- **Reproduce:** preview, `/`, compare touch 390 with 390 (mouse).
- **Why:** `web/page.css` `@media (pointer: coarse) { .approval button { min-block-size: 44px; padding-inline: 18px } }` matches `.gist-of`, which is a `<button>`; `.gist-of { padding: 0 }` comes earlier and loses.
- **Severity:** low (cosmetic).
- **Decision:** fix.
- **Status:** seen, preview, touch 390 (`390-touch-two-approval-cards-fill-the-list-gist-indented.png`).

### PD-16. Press targets under 44 px on a phone
- **Where:** across the narrow page with touch. Full table in the document, section 3.
- **What happens / expected:** the smallest, with what a slip costs: the filters "Needs you", "Unread", "Working" (32 px tall, 5 px apart); the "+" beside a project's heading (32×32); the resting fold and "Archive done" (36 tall; "Archive done" archives at one press); copy, quote and link under an answer (24×24, press area 28×44, 4 px apart); the thinking levels in the sheet (35 to 48 by 32, touching each other; a press changes the level at once, mid-run too); "Copy address" in a portal's bar (24×24, with no enlarged area, between two 44 px buttons); a diff line (19.5 px tall, and a press opens a comment field); Usage's range and measure switches (28 tall) and its day columns at "90d" (4 px wide). Expected: 44×44 px for anything pressed with a finger, as the bars, rows and sheet actions already are.
- **Reproduce:** preview, touch 390; measure with `getBoundingClientRect`.
- **Why:** `web/page.css` `.filters button { min-block-size: 32px }`, `.group .add { 32px }`, `.resting button { 36px }`, `.sheet .levels { 36px }`, `.days { grid-auto-columns: minmax(0, 1fr) }`; the `pointer: coarse` blocks enlarge some controls and not these.
- **Severity:** medium.
- **Decision:** fix.
- **Status:** seen (measured), preview and stress preview, touch 390 (`390-usage-90-days-columns-4px-wide.png`).

### PD-17. The list is 300 px on a wide page however wide the window, so a 1440 px screen shows less of each row than a 390 px phone
- **Where:** the list, wide.
- **What happens / expected:** "Failed: The model's provider is ove…", "PR 12 open · Asks whether to merg…", "Rewrite the onboar…" at 1440; the same rows are whole or longer at 390. The list cannot be widened. Expected: a product call on whether the list should grow or be resizable.
- **Reproduce:** preview, 1440 against touch 390.
- **Why:** `web/page.css` `@media (width >= 860px) { main { grid-template-columns: 300px minmax(0, 1fr) } }`.
- **Severity:** low.
- **Decision:** product call.
- **Status:** seen, preview and stress preview.

### PD-18. Two approval cards take the first two thirds of a phone's list
- **Where:** the narrow list when approvals wait for agents other than the open one.
- **What happens / expected:** each collapsed card is about 190 to 250 px tall with touch; with two, the filters start at 535 px of 844 and the first row at about 620. A new card pushes every row down under the finger. A long tool name breaks mid-word. Expected: approvals do not hide the list they sit above.
- **Reproduce:** stress preview, touch 390, `/`.
- **Why:** `web/agent-list.tsx` draws `ApprovalCards` at the top of the scroller, one full card per approval; `web/page.css` `.approval`, `overflow-wrap: anywhere`.
- **Severity:** low.
- **Decision:** product call.
- **Status:** seen, stress preview, touch 390 (`390-touch-two-approval-cards-fill-the-list-gist-indented.png`).

### PD-19. A swipe back works on some parts of a chat and not on others that look the same
- **Where:** a chat, narrow, with touch.
- **What happens / expected:** the swipe does not start on the message box, a field, the agent's desktop, or anything that scrolls sideways. So it goes back from a table that fits and not from one that overflows; from the next steps when the pills fit ("Rain alerts": back) and not when they overflow ("overnight-devloop": the pills scroll). In a portal the app's frame takes touches, leaving the 48 px bar. Expected: the owner can tell where the gesture works.
- **Reproduce:** preview, touch 390: swipe right starting on the first pill of the next steps in "Rain alerts", then in "overnight-devloop"; on the code block of "overnight-devloop"; on its table.
- **Why:** `web/swipe-back.ts` `NOT_FROM`, `scrollsSideways` (`web/swipe.ts`).
- **Severity:** low.
- **Decision:** product call.
- **Status:** seen, preview, touch 390, dispatched swipes. The portal case is inference.

### PD-20. Marking a row read by a swipe can make it vanish at once
- **Where:** the list, with touch.
- **What happens / expected:** "Dark mode for the charts" (unread, "PR 38 released") swiped right to "Read" became done and moved into the folded "1 done" line at that instant, with nothing to say where it went and no undo. Expected: a row acted on stays in sight, or says where it went.
- **Reproduce:** preview, touch events, swipe that row right past 84 px.
- **Why:** `web/agent-list.tsx` `markOf` → `api.seen`; `clients/pi-roam/agent-groups.ts` `signOf` makes a read family with all landings over "done", and `isResting` folds it.
- **Severity:** low.
- **Decision:** product call (belongs with list/row-swipes.md).
- **Status:** seen, preview, 1440, dispatched touch.

### PD-21. The wide ⋯ menu opens at the window's corner, over Changes when that is beside the chat
- **Where:** the chat's bar at 1200 px and over with Changes, Desktop or a portal open.
- **What happens / expected:** the button is at 816 to 860 px across; the menu opens at 1206 to 1432 px, over the other column. Same as raw/header.md H-22.
- **Why:** `web/page.css` `.menu { position: fixed; inset: calc(50px + env(safe-area-inset-top)) 8px auto auto }`.
- **Severity:** low. **Decision:** fix.
- **Status:** seen, preview, 1440 (`1440-more-menu-opens-over-changes-far-from-its-button.png`).

### PD-22. Changes, a portal, Usage and Settings do not pad for a phone's home indicator
- **Where:** an iPhone without a home button, in the browser or installed.
- **What happens / expected:** with a bottom inset of 34 px the message box, the round "+", the sheet, the Desktop screen and the "read only" line keep clear of it. Changes ends with 24 px of padding and its list of files runs to the edge; a portal's frame runs to the edge (844 of 844); Settings' last line ended at 824, inside the zone; Usage is the same as Settings. Expected: the same padding everywhere.
- **Reproduce:** preview, touch 390, Chrome's `Emulation.setSafeAreaInsetsOverride` with `{top: 47, bottom: 34}`; open `/a/pull/changes`, `/a/pull/portal/5173`, `/settings`.
- **Why:** `web/page.css`: `.files { padding: 12px 0 24px }`, `.portal iframe`, `.rows { padding: 16px 16px 20px }` have no `env(safe-area-inset-bottom)`.
- **Severity:** low.
- **Decision:** fix.
- **Status:** seen with emulated insets; not on a phone.

### PD-23. While "+" is dragged over a project, its "Yes" and "No" pills lose their shape
- **Where:** the list while dragging "+" (either layout).
- **What happens / expected:** the group under the "+" gets a grey ground and a blue outline. Rows keep their own white ground, so the grey shows only between rows, and it is the same grey as the "Yes" and "No" pills, which merge into it. Expected: the highlight reads as one area.
- **Reproduce:** preview, touch 390, drag the round "+" over "weather-app".
- **Why:** `web/page.css` `.group[data-drop] { background: var(--fill) }`, `.row > a { background: var(--semantic-color-background-canvas) }`, `.step { background: var(--fill) }`.
- **Severity:** low (cosmetic). **Decision:** fix.
- **Status:** seen, preview, touch 390, dispatched drag (`390-dragging-plus-drop-highlight-hides-yes-no-pills.png`).

### PD-24. Nothing on a phone says that "+" can be dragged onto a project
- **Where:** the round "+", narrow.
- **What happens / expected:** the wide "+" has the title "New agent. Drag it onto a project to start one there."; the round one has no title, and titles do not show on touch anyway. On touch the "+" beside each heading is always visible and does the same in one press. Expected: either the drag is discoverable or it is not needed on a phone.
- **Why:** `web/agent-list.tsx` (the two buttons), `web/page.css` `@media (hover: none) { .group .add { opacity: 1 } }`.
- **Severity:** low. **Decision:** product call.
- **Status:** read; the always-visible "+" seen at touch 390, the hidden one and its hover seen at 1440.

### PD-25. Text that only a hover shows
- **Where:** tooltips (`title`), wide with a mouse only.
- **What happens / expected:** the whole of a cut status line; the full date and time of a message (the visible time never has the year); a watch chip's address; a day's amount on Usage without selecting the day. None is reachable on touch. Expected: nothing a person needs is in a tooltip only.
- **Why:** `web/agent-list.tsx` `Row`, `web/chat-rows.tsx` `Clock`, `web/watch-chips.tsx`, `web/usage.tsx`.
- **Severity:** low. **Decision:** product call.
- **Status:** read (attributes seen in the page's elements at both sizes).

### PD-26. On touch, the link and time of one's own message are hidden until the bubble is pressed, and nothing says so
- **Where:** the conversation with `hover: none`.
- **What happens / expected:** an answer shows its copy, quote, link and time always; the owner's own bubble shows its link and time only after a press on the bubble, and hides them at the next press. With a mouse they always show. Expected: one rule, or a sign that the bubble can be pressed.
- **Why:** `web/page.css` `@media (hover: none) { .said:not([data-acts]) > .acts { display: none } }`; `web/chat-rows.tsx` `Said` toggles `data-acts` on click.
- **Severity:** low. **Decision:** product call.
- **Status:** read; at 1440 the computed display of `.said .acts` was `flex` (seen).

### PD-27. "Next agent in the list" and "Previous agent in the list" do nothing, and are hidden from the narrow palette while their keys stay live
- **Where:** the palette on wide; Ctrl+Alt+↓ and ↑ on both.
- **What happens / expected:** same as raw/global.md G-1: `.list li > a` matches no row (0 of 14 in the preview). Added here: the narrow palette leaves the two commands out, but the shortcut is not gated by width, so on a narrow window with a keyboard the key is swallowed and nothing happens.
- **Reproduce:** preview, 1440 and 390 (mouse), open "Notes on the launch", Ctrl+Alt+↓; or Ctrl+K and press "Next agent in the list".
- **Why:** `web/palette.tsx` `step`, `REPEATED`.
- **Severity:** high in G-1. **Decision:** fix.
- **Status:** seen, preview, 1440 and 390.

### PD-28. The installed page: light colours only, one icon, nothing reopened, no way to reload by hand
- **Where:** the page added to a phone's home screen.
- **What happens / expected:** the manifest's `background_color` and `theme_color` are both "#fcfcfc" (the dark `theme-color` is in `index.html` only), so the splash is light in dark mode; the one icon is 512×512 with no maskable variant; `start_url` is "/" and nothing remembers the open agent, so an installed page that the phone threw out reopens at the list with "Loading…"; a message that was "Sending…" then is in `sessionStorage` only and is gone with it; the page cannot be pulled to refresh and has no reload control. Expected: a product call on how much an installed page should restore.
- **Why:** `web/public/manifest.webmanifest`, `index.html`, `web/kept.ts` (`sessionStorage`), `web/page.css` (`html, body { overflow: hidden }`, `.scroll { overscroll-behavior: contain }`).
- **Severity:** low. **Decision:** product call.
- **Status:** read only.

### PD-29. A notification pressed for the agent that is already open adds a second history entry; with several windows it opens in whichever the browser lists first
- **Where:** a notification press while the page is open.
- **What happens / expected:** the service worker focuses `pages[0]` and posts the address; the page calls `go(path)`, which always pushes. If that agent is already showing, the first Back seems to do nothing. With two windows the first listed is used, not the one last used. Expected: no entry for a move to the same place.
- **Why:** `web/public/notifications.js` `open`; `web/notifications.tsx` `useNotificationPresses`; `web/hooks.ts` `go`.
- **Severity:** low. **Decision:** fix.
- **Status:** read only.

### PD-30. Two `only-wide` classes in the wide figures can never apply
- **Where:** code only.
- **What:** `web/figures.tsx` `Figures` marks its meter and "CH *rate*" `only-wide`, but `web/chat.tsx` draws `Figures` only when `!narrow`. Either the narrow figures were meant to be this component without those two parts, or the classes are left over.
- **Severity:** low. **Decision:** fix.
- **Status:** read only.

### PD-31. At `/`, widening the window shows "New agent" without the cursor in its box; loading wide puts it there
- **Where:** a window widened past 860 px at `/`.
- **What happens / expected:** the new-agent screen is drawn (hidden) on narrow and asks for the focus then, which a hidden box cannot take; when the window widens nothing asks again. Loaded at 1440 the box has the focus. Expected: the same either way.
- **Why:** `web/new-agent.tsx` `focused`; `web/message-box.tsx` effect on `[focused, actionsRef]`.
- **Severity:** low. **Decision:** fix.
- **Status:** seen, preview, 390 → 1440 (focus on `body`) against a load at 1440 (focus in the box).

## State machines

### PD-M1 ★ Which page a person gets
- **Where:** `web/hooks.ts` `NARROW`, `useNarrow`, `tell`; `web/page.css` media queries; `web/message-box.tsx` `touch`; `web/keyboard.ts` `TOUCH`; `web/agent-list.tsx` (`window.innerWidth >= 860`); `web/shortcuts.ts` `isMac`; `web/notifications.tsx` `stateNow`.
- **States:** the product of width band {under 480, 480 to 859, 860 to 1199, 1200 and over} × main pointer {coarse, fine} × hover {none, hover} × touch events {arrive, do not} × machine {Apple, other} × installed {yes, no (never read)}.
- **Made from:** seven independent tests, read in different ways: a module-level `MediaQueryList` behind `useSyncExternalStore` (live), the stylesheet (live), `touch.matches` read when the message box draws, `TOUCH.matches` read at each `go("/new")`, `matchMedia(…).matches` read when a picker draws, `window.innerWidth` read at each row click, `navigator.platform` read once.
- **Moves on:** resizing, rotating, zooming, attaching a mouse or keyboard.
- **Combinations nobody chose:** narrow + fine pointer (the phone layout with no swipes, so no row actions and no "Read"); wide + coarse (row swipes and no swipe back; Enter does not send; 44 px approval buttons in a 300 px list); 860 to 1199 (wide list, phone-style Changes); narrow + hover (the "+" beside a heading invisible until hovered in a one-column list); coarse + a keyboard (Enter is a new line).

### PD-M2 The bottom sheet against the width
- **Where:** `web/chat.tsx` `showMore`, `narrow && <Drawer.Root open={showMore}>`.
- **States:** closed; open; open-but-not-drawn (wide while `showMore` is true).
- **Moves on:** "More", the line under the name, a press outside, Escape, any action, "Tokens and cost" (`onUsage` sets it false); crossing 860 px moves between open and open-but-not-drawn.
- **Smell:** the third state is invisible and turns back into "open" with no press (PD-10). A new chat (`key={id}`) resets it.

### PD-M3 A swiped row (adds to P10)
- **Where:** `web/agent-list.tsx` `useRowSwipes` (`swiped`, `closedAt`), `web/swipe.ts`.
- **Additions:** the machine has no width or pointer condition, so it runs on wide with touch and its open state survives a resize (PD-11). "Open" is reachable for a row with no buttons (PD-12): the release test is `at < (-84 × buttons) / 2`, true for zero buttons and any leftward release. The open row's "Archive" can be under the round "+" (PD-1). `touchcancel` ends a swipe as released at the start (seen: no mark made, row back).

### PD-M4 Swipe back (adds to P11)
- **Where:** `web/swipe-back.ts`, `web/swipe.ts`, `web/hooks.ts` `back`.
- **States:** as in the document's diagram: resting; undecided; peeking; settling back (180 ms); leaving (180 ms).
- **Guards at the start:** narrow; a destination exists (not the list); one finger; 24 px or more from each edge; the target is inside the shown screen; not in `.field, .desktop .screen, [role='dialog'], input, textarea, [data-base-ui-swipe-ignore]`; not in something that scrolls sideways and overflows; no text selected.
- **Numbers (seen with dispatched touches at 390):** 90 px slow: back to rest. 140 px slow (over 35 % of 390 = 136.5): leaves. 55 px in 60 ms: leaves. 250 px from x = 10: not taken.
- **Smells:** native dialogs are not in the guard (PD-3). Whether the gesture starts depends on whether the element under the finger happens to overflow sideways (PD-19). Becoming wide mid-swipe cleans up (seen).

### PD-M5 Dragging "+" (adds to P21)
- **Where:** `web/drag-new.ts` `useDragNew`.
- **States:** idle; pressed (under 8 px moved: a release is a press and opens "New agent"); dragging (the button follows, `data-dragging`, `data-dragging-new` on the root); over a group (`data-drop`); edge-scrolling (within 56 px of the list's top or bottom, 10 px a frame, only after the pointer has first been away from both edges, since the round "+" starts at one); dropped on a group (opens `/new?project=…`); dropped elsewhere (nothing); cancelled (Escape, `pointercancel`).
- **Made from:** closure variables `isDragging`, `hasLeftEdges`, `over`, `frame`, the ref `hasDragged` (swallows the click that follows a drop), and four listeners on `window`.
- **Smell:** the listeners outlive the button being hidden by a change of layout (PD-11b).

### PD-M6 The keyboard stand-in (confirms P22)
- **Where:** `web/keyboard.ts`, `web/hooks.ts` `go`.
- **States:** none; stand-in focused; taken over by the message box (the stand-in removes itself on blur); given up after 2 s.
- **Seen (touch 390, offline):** added at 0 ms, the box focused at 85 ms, removed at 128 ms. Runs for every `go` to `/new` on a coarse pointer, whatever started it.

### PD-M7 A slide
- **Where:** `web/hooks.ts` `tell` (`slides` counter, `data-nav` on the root), `back` (`isGoingBack`), the `popstate` and `pageshow` listeners; `web/page.css` `html[data-nav]…`.
- **States:** still; sliding forward; sliding back (220 ms each).
- **Guards:** narrow at the moment of the move; not reduced motion; view transitions supported; the screen is not already showing (same path, or a swipe already moved it away); for `popstate`, only when the page itself asked to go back.
- **Smell:** the direction is "back" whenever the next path is `/` and "forward" otherwise, so going from Changes back to the chat by `back()` slides back but `go` to a chat from Usage slides forward whatever the history. The rules sit inside the narrow media query while the decision to slide was taken in script, so a resize mid-slide leaves a transition with no keyframes (not seen).

### PD-M8 Which key sends
- **Where:** `web/message-box.tsx` `submitShortcut`; `web/diff.tsx` `CommentForm`.
- **States:** Enter sends (fine pointer); only ⌘/Ctrl+Enter sends (coarse pointer); in a line comment only ⌘/Ctrl+Enter adds (always).
- **Smell:** decided by the pointer and read at draw time; no visible state (PD-8).

## Corrections

- **goal.md, "Things already established", and the glossary's *Narrow and wide*:** "Touch (`pointer: coarse`) only changes Enter in the message box" / "changes only what Enter does in the message box". In behaviour, `pointer: coarse` changes three things: what Enter does (`web/message-box.tsx`), the keyboard stand-in on the way to "New agent" (`web/keyboard.ts`), and whether a model, project or repository picker focuses its search field (`web/model-picker.tsx`, `web/project-picker.tsx`, `web/repository-picker.tsx`). In looks it also sets 44 px approval buttons, larger press areas for chips and for the icons under an answer, and 40 or 44 px minimum heights (`web/page.css`, four blocks). Separately, `hover: none` hides shortcut hints, shows the "+" beside headings, and hides the link and time under one's own message; `pointer: fine` hides the Desktop screen's "Keyboard" button; and the swipes and the drag follow touch and pointer events with no media query at all.
- **glossary, *Narrow and wide*:** "the page has two layouts and one breakpoint". There are three breakpoints in `web/page.css` (480, 860, 1200 px) and, for Changes, Desktop and a portal, three layouts.
- **glossary, *Beside the chat*, and foundations/navigation.md, "Two layouts":** "On a wide page, Changes, Desktop or a portal open as a second column to the right of the chat" / "At 860 px and wider … chat and one of Changes, Desktop or portal can share the right". Only from 1200 px. From 860 to 1199 px they replace the chat and the list stays (`.agent[data-beside] > .chat { display: none }`; seen at 1000×800).
- **foundations/navigation.md, "Two layouts":** the swipe back is "not from … a dialog". It is not from an element with `role='dialog'` (the bottom sheet and the palette, which are outside `main` anyway); the native Rename, share and move dialogs are not excluded (seen for Rename).
- **foundations/navigation.md, "Two layouts":** "Narrow has the search magnifier in the bar; wide has ⌘K and the search field." ⌘K (Ctrl+K) works at any width with a keyboard (seen at 390); only the field is wide-only. Likewise the row swipes are not a narrow thing: they need touch events and work at 1440 (seen, dispatched).
- **foundations/navigation.md, "Anything else shows the new-agent screen (wide) or the list (narrow)":** right, and worth adding that this includes `/` after "Mark as unread" and after archiving from the chat, where the wide owner lands on "New agent" with the cursor in the box.
- **README, "Scope decisions" / glossary *The page*:** "It can be installed to a phone's home screen" is true; nothing in the page behaves differently when installed (no `display-mode` query anywhere).
- **state-machines.md P10:** add that "open" is reachable for a row with no buttons and that the machine runs at any width. **P11:** the guard list omits native dialogs. **P21:** dragging "+" is a machine of its own (PD-M5). **P22:** confirmed, with timings.
- **list/answers-from-the-list.md (pilot), Variants, Device:** "On a narrow page the buttons sit in the swipe area of the list but are not part of the row". The swipe area is the list at any width; the sentence holds for a wide touch screen too.
