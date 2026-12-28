| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| PD-1 | fixed | The phone + stays in reach at bottom right. It disappears during a swipe; rows scroll above it, including the last (lastRowClearsThePlus). |
| PD-2 | fixed | Suggested replies wrap at narrow widths. The old Ship/Review actions are gone; long labels and later actions no longer run off to the right (web/page.css, web/next-steps.tsx). |
| PD-3 | fixed | Swipe-back excludes native dialog ancestors as well as role=dialog, including move, share and rename (web/swipe-back.ts). |
| PD-4 | fixed | Mark unread now uses the same next-row fallback as Archive on wide pages, and does not redirect a later chat (web/chat.tsx). An empty list still leads to /. |
| PD-5 | gone | A branch is no longer prepended to the visible question. Attention text spans the row and wraps to two lines (Row). |
| PD-6 | duplicate | L7. Fine pointer and keyboard focus expose the same named buttons. |
| PD-7 | gone | Show changed files is in wide More even with no changes. Opened the empty Changes pane alongside Notes in Chrome. |
| PD-8 | kept | Enter still follows the primary pointer, not keyboard attachment. No new persistent hint added to the composer (web/message-box.tsx). |
| PD-9 | duplicate | W-16. The 860 and 1200 px breakpoints deliberately allow list plus one pane before there is room for all three (web/page.css, web/hooks.ts). |
| PD-10 | fixed | Reset the sheet on widening. Opened Rain alerts More at 390, widened to 1024 and returned to 390; the sheet stayed closed. |
| PD-11 | fixed | Layout changes clear a swiped tray and cancel a + drag, including its drop marker and animation frame (web/agent-list.tsx, web/drag-new.ts). |
| PD-12 | duplicate | L6. Shared rows have no left or right action. |
| PD-13 | fixed | The phone More sheet wraps the full title, and the model has a separate setup control rather than competing with the status text (web/chat.tsx, web/page.css). |
| PD-14 | fixed | Reply labels wrap inside the button, including unbroken words. Compared long labels at 390 px; only excessive total height scrolls vertically. |
| PD-15 | fixed | Touch padding now targets decision buttons rather than the approval’s argument summary (web/page.css). |
| PD-16 | left | Partly fixed in `83073ef`. At 390 px, Chrome touch hit tests gave the phone sheet’s thinking levels and Usage switches 44 px of height and portal Copy address 44 × 44 between Reload and Open. List filters, group folds, Archive all and answer actions already had extended targets. No list layout change. The 19.5 px diff lines still take a tap across their full width and 90-day bars are still about 4 px wide; sliding now previews each day. Making every line and column independently 44 px would move the content. |
| PD-17 | kept | The wide list still reserves 300 px. Making it responsive trades room with the chat and work pane; no width preference was specified. |
| PD-18 | duplicate | AP-7. Approval cards can still occupy substantial height. They are actionable tool decisions, not the removed list answer pills. Compacting them could obscure what is approved. |
| PD-19 | kept | A right swipe now goes back from the start of a wide table or code block and from an unfocused box (`scrollsBack`, `43f0b99`). Which surface has the gesture is still not advertised; a scrolled block, remote session or frame can keep it. |
| PD-20 | gone | Old unread-only filtering is gone. Marking a row read can still move it to another section, matching the new section model. |
| PD-21 | fixed | Named CSS anchor follows More instead of the window edge; confirmed matching right edges at 860 in a 1440 px preview with Changes open. Unsupported browsers use the edge fallback. |
| PD-22 | fixed | Added bottom safe-area padding for files, portal, Settings and Usage (web/page.css). Real home-indicator insets were not measured. |
| PD-23 | gone | No list question pills or project-group drop zones remain. The drag targets project filters instead (Projects). |
| PD-24 | kept | Holding or sliding from the phone + now shows recent projects; the gesture still has no hint on the closed button. Tapping a project and then + gives the same destination without dragging. |
| PD-25 | fixed | `83073ef`: More wraps the status; tap a timestamp for the date including year and seconds, a watch name for the full address and link. Slide across Usage for daily amounts without changing the selection. Chrome touch tested GitHub and Worker addresses; offline tests use touch events for the time, neighbouring Copy link target and chart selection. |
| PD-26 | kept | The owner bubble still toggles actions on press (web/chat-rows.tsx). Permanently exposing actions changes transcript density. |
| PD-27 | duplicate | G-1. Current row links are selected correctly. Narrow Search still omits the stepping actions. |
| PD-28 | kept | Standalone launch still uses /, one icon and light launch colours. Manifest changes and a bespoke reload control are separate installed-app choices. |
| PD-29 | fixed | A press prefers an existing window at the target path and avoids pushing the same pathname into history (web/public/notifications.js, web/notifications.tsx). |
| PD-30 | fixed | Removed redundant only-wide classes from Figures. Chat mounts that component only in wide mode (web/figures.tsx). |
| PD-31 | gone | NewAgent now mounts when the root becomes wide; the focused box is no longer mounted invisibly on narrow root (web/main.tsx, web/message-box.tsx). |
