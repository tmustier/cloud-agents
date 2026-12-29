| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| L1 | fixed | Family Stop now considers active descendants even if the head is idle (integration: web/chat.tsx, src/agent.ts). |
| L2 | duplicate | AP-1. A stopped agent’s pending approvals should no longer be actionable. |
| L3 | duplicate | G-1. Both used the obsolete row selector. Ctrl+Alt+Down now opened Notes in preview. |
| L4 | fixed | web/agent-list.tsx tracks pending operations by row ID instead of sharing one action lock across the list. |
| L5 | fixed | The pending row dims, exposes aria-busy and reports immediate failures beside it (web/agent-list.tsx, web/page.css). |
| L6 | fixed | Swipe starts only in an available direction. Shared rows have neither actions nor read marks (useRowSwipes). |
| L7 | gone | Under exposes named buttons on hover or focus with a fine pointer. Pure touch screen-reader interaction remains unverified. |
| L8 | gone | Section counts and the header count families; the old state filters are gone. The Back label separately counts other agents (web/news.ts). |
| L9 | gone | Archive all includes both visible and quiet Done families. A selected head can move out of quiet without changing eligibility (Sweep). |
| L10 | fixed | useExpansion remembers an explicit close even for the selected descendant. It can reveal a different selection later. |
| L11 | gone | The former state filters no longer exist. Empty sections are omitted and project selection is constrained to available choices. |
| L12 | fixed | List and chat use the same separate live and archived trees. test/sections.test.ts covers an archived branch with its own child. |
| L13 | fixed | Shared childOrder and NodeSign align live child lists. The turn still records the historical calls separately (web/started.ts, web/chat-rows.tsx). |
| L14 | kept | A pin belongs to one agent, but promotes its family (web/sections.ts). Unpinning siblings from the head would change which agent the action controls. |
| L15 | gone | Archive is offered even when busy; the dialog offers stopping or hiding until news (web/later-dialog.tsx). |
| L16 | gone | A held Archive can be undone before commitment, including a swipe action (web/away.ts). |
| L17 | fixed | Read follows the first unread descendant when the head has none, instead of making the head unread (useRowSwipes). |
| L18 | kept | A child report can wake a top-level parent with an owed run. Changing report semantics affects notifications beyond the list (src/agent.ts deliver). |
| L19 | fixed | An idle family member keeps its recorded question, status line and actionable mark when stopped. `attentionOf` and the offline family-stop regression verify the distinction from interrupting active work. |
| L20 | kept | Folded headings aggregate winning marks; a child working behind a stronger need can remain hidden. Done is a section, not an extra icon (Marks, web/page.css). |
| L21 | gone | Projects are filters, not moving groups. Their recent-use order is held while hovered or selected (Projects). |
| L22 | gone | Child attention text spans the row and wraps to two lines. The old columns no longer squeeze it (web/page.css). |
| L23 | duplicate | PD-1. The phone + hides when a row is swiped; it stays at bottom right otherwise. |
| L24 | gone | web/main.tsx combines live busy state and optimistic sends with the polled list. Other metadata still awaits a read. |
| L25 | gone | A single working mark is used; the previous schedule/watch columns are no longer part of ordinary rows (Row, MarkSign). |
| L26 | fixed | Busy and archived chats no longer offer Unread; the tray excludes archived and running rows or rows without a known answer. |
| L27 | fixed | The Read threshold is emphasised while dragging. A short flick can expose controls but does not commit a read (web/page.css, useRowSwipes). |
| L28 | fixed | `3551dbc`: keep the existing failure and last-read time in view as the list scrolls. `web/agent-list.tsx` reserves the notice’s height for keyboard scrolling. Before the fix the phone test lost the notice above the visible rows. `test/offline.e2e.test.ts` disconnects a scrolled list, releases an older read, scrolls to the bottom and reconnects. Checked at 390 and 1440 px in Chrome. |
| L29 | fixed | Batch completion waits for all outcomes and refreshes on partial failure (integration: web/away.ts). |
| L30 | kept | A start with no matching list record remains plain text in AgentLines; there is no known agent ID to link yet. |
| L31 | fixed | New: filtering away Pinned after closing Needs you hid the rows and the only way to expand them. Group now stays open without a visible heading. Reproduced the sequence in preview. |
| L32 | fixed | New: a single remaining project could keep a hidden filter applied. Clear the selection when the strip vanishes (AgentList). |
| L33 | fixed | Archived, Later, Waiting and Scheduled overlapped in one list. Each thread now has one place: `sectionOf` in web/sections.ts and `timelineOf` in web/scheduled.ts. test/sections.test.ts checks that none is in neither. |
