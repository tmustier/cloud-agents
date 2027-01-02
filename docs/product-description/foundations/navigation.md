# Navigation, layout and what is kept

## Addresses

| Address | Visible destination |
| --- | --- |
| `/` | Threads. Phone: list. Wide: list and New thread. |
| `/focus` | Focus: one-at-a-time triage of approvals, questions, failures, missed schedules and unread results. |
| `/scheduled` | Scheduled jobs, one-offs, deferred threads and Worker watches. Legacy `/standing` opens Scheduled. |
| `/archive` | Archived families, newest archived first. |
| `/new`, `/new?project=<id or none>` | New thread with the requested project or no project. An unavailable explicit choice is not silently replaced by another. |
| `/a/<id>` | The conversation. Adding `#m<entry>` or `#m<entry>-<part>` can load earlier history to find a message. |
| `/a/<id>/changes`, `/a/<id>/desktop`, `/a/<id>/agents`, `/a/<id>/file/<fileId>`, `/a/<id>/portal/<port>` | A work panel (changed files, Desktop, child agents, a single workspace file, or a sandbox portal). The panel can explain that an old link is unavailable. |
| `/cost` | Cost and usage. Legacy `/usage` opens Cost. |
| `/settings`, `/settings/models` | The scrolling Settings page and the Models page. |
| `/settings/<part>` | Scrolls to a Settings section: `connections`, `secrets`, `details`, `projects`, `sandbox`, `profiles`, `members`, `appearance`, `notifications`, `voice` or `platform`. An ordinary index press scrolls within Settings without changing the address. |

A route identifies an agent, not a name or a project. A rename does not break a message link. A portal address on its own host requires a separate session. The list filter, a fold, an open sheet, a picture viewer and a draft are not part of a shared chat address.

## Two layouts

Narrow means below 860 px, or below 500 px high: a phone on its side keeps the layout it has upright (`web/panes.ts`). One screen is visible at a time. The phone’s list `+` stays at the bottom right, clear of the last row and out of the way of swipe actions. Hold or slide up from it to choose a project, or pull it left to talk. Wide means 860 px or more: the list stays beside the current screen, with `+` in the bar. Between 860 and 1199 px a work panel still replaces the chat. At 1200 px or more the list, conversation and one panel can coexist. Changing width can dismiss an open sheet, tray or drag. It does not start or stop the agent. [Phone and desktop](../cross-cutting/phone-and-desktop.md).

## Back and places

The four places — Focus, Threads, Scheduled and Archive — form the base layer (`web/places.ts`). Opening a chat, New thread or Settings layers over whichever place was visited last, so pressing Back or swiping right returns to that place. On a phone, swiping right in a place itself opens the menu instead of going back.

A panel’s Back targets its own chat, even when another panel was the preceding screen. Browser Back follows history. A link to the chat that is open already adds no entry, so one swipe still leaves it. A link opened in a fresh tab need not have a previous in-app entry. A selection in the roomy workspace can replace an existing panel without adding each tab to history. Archiving the open chat on a wide screen moves to the adjacent row without duplicating history entries. A drawer, picker or editor can take the gesture or key before the page does. A remote desktop and an embedded app can own their input.

New thread illustrates why navigation and submission are independent: a start can succeed after the owner swiped away. A return during a swipe waits to see whether it completed. A cancelled swipe can still enter the new chat. If the owner left, the list catches up without taking over a new screen. A failed background start returns its words to New thread and reports the failure.

## What is kept, and where

| Lifetime | Examples | What it is not |
| --- | --- | --- |
| Current control | Change requested on an approval, open menu or picker. | A saved message draft. |
| Current page | Undo timers, sending order, open panels, live streams, and up to 40 chats in memory. | A lock on another tab. |
| Current tab, across reloads | Pending send ids and editable drafts. | Proof that the agent is still working or that a queued item is still pending. |
| Device, until sign-in ends | The page itself (`web/page-worker.js`), the last list, approvals, models and workspace/projects, the ends of 12 recent chats (up to 100,000 characters each), unsent outbox messages (`web/outbox.ts`), and in-progress replies to open multi-question cards (`web/replies-kept.ts`, merged per tab so independent answers elsewhere are preserved). Cached state also clears after seven days without a Worker sign-in confirmation. At a detected sign-out, unsent drafts move to the tab. | The current state. Attachments that were still uploading are not kept. |
| Device | Preferences, remembered choices and folds. Some selections are kept as identifiers rather than names. | The same choice on every other device. |
| Worker | Conversation, open asks, model and mode choices, approval records, latest drafts, schedules, watches, "Choose for me" records and read position. | A local Undo timer or the contents of an unsubmitted form. |
| Sandbox or runner | Working files and processes. Sandbox backups have separate retention; a paired runner has its own files. | A substitute for an uploaded attachment or pushed commit. |

## Staying up to date

After the first visit the page opens from the device, without waiting for the network, and draws the last list from there. When a release is out, it first gets all of the newer page and then loads it, unless the owner has begun to do something. A press before the newer page is there only puts it off: it then loads at once as they next come back to the app. Focus stays on the card that was looked at. A first visit, or one after a sign-in, comes over the network: that document can include a list, workspace, models and an agent snapshot. The visible page normally refreshes list and approvals together every five seconds, while confirmed actions patch the list optimistically via `listWrites` (`web/list-writes.ts`).

The chat has a stream of its own and can open from a recent copy: the page fetches the likeliest next chats and those of the rows on screen ahead (up to three in flight at once), keeps up to 40 in memory, and writes the end of 12 recent ones to device storage 800 ms after streaming pauses (`web/kept.ts`). “Reconnecting…” means the visible chat may be behind. A failed list read, or one that takes over six seconds, can leave the saved list and a notice with its age. The two views can disagree briefly. A fresh stream can report a parked tool or a stopped run before the next list read. Suggested replies require a matching, settled conversation. The end must have come into view on a visible page. [Read and unread](agent-states.md#unread-and-needs-you).

## Sign-in

“Sign in” after a lost session is not Retry of an unsent operation. A rejected action can leave a local error while earlier accepted work goes on remotely. A linked portal can need its own fresh sign-in. Notification permission belongs to a browser or installed copy, not to the conversation.

Source: `src/page-route.ts`, `src/web.ts`, `web/main.tsx`, `web/places.ts`, `web/settings-parts.ts`, `web/hooks.ts`, `web/list-writes.ts`, `web/swipe-back.ts`, `web/panel.tsx`, `web/kept.ts`, `web/draft.ts`, `web/replies-kept.ts`, `web/unsent.ts`, `web/outbox.ts`, `web/shell.ts`, `web/held.tsx`, `web/settled.ts`, `web/page.css`.
