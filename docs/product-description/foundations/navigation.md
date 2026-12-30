# Navigation, layout and what is kept

## Addresses

| Address | Visible destination |
| --- | --- |
| `/` | Phone: list. Wide: list and New agent. |
| `/new`, `/new?project=<id or none>` | New agent with the requested project or no project. An unavailable explicit choice is not silently replaced by another. |
| `/a/<id>` | The conversation. Adding `#m<entry>` or `#m<entry>-<part>` can load earlier history to find a message. |
| `/a/<id>/changes`, `/a/<id>/desktop`, `/a/<id>/agents`, `/a/<id>/portal/<port>` | A work panel. The panel can explain that an old link is unavailable. |
| `/scheduled`, `/settings/models`, `/cost`, `/settings` | Scheduled, Models, Cost and the scrolling Settings page. The old `/standing` link still opens Scheduled, and `/usage` opens Cost. |
| `/settings/<part>` | Models, Connections, Secrets, Your details, Projects, Members, Voice or Platform keys. An ordinary index press scrolls within Settings without changing the address. On a phone the back arrow is “All agents”. |

A route identifies an agent, not a name or a project. A rename does not break a message link. A portal address on its own host requires a separate session. The list filter, a fold, an open sheet, a picture viewer and a draft are not part of a shared chat address.

## Two layouts

Narrow means below 860 px. One screen is visible at a time. The phone’s list + stays at the bottom right, clear of the last row and out of the way of swipe actions. Hold it or slide away to choose a project. Wide means 860 px or more: the list stays beside the current screen, with + in the bar. Between 860 and 1199 px a work panel still replaces the chat. At 1200 px or more the list, conversation and one panel can coexist. Changing width can dismiss an open sheet, tray or drag. It does not start or stop the agent. [Phone and desktop](../cross-cutting/phone-and-desktop.md).

## Back

A narrow chat’s arrow and a completed swipe can reveal the list. A panel’s Back targets its own chat, even when another panel was the preceding screen. Browser Back follows history. A link to the chat that is open already adds no entry, so one swipe still leaves it. A link opened in a fresh tab need not have a previous in-app entry. A selection in the roomy workspace can replace an existing panel without adding each tab to history. A drawer, picker or editor can take the gesture or key before the page does. A remote desktop and an embedded app can own their input.

New agent illustrates why navigation and submission are independent: a start can succeed after the owner swiped away. A return during a swipe waits to see whether it completed. A cancelled swipe can still enter the new chat. If the owner left, the list catches up without taking over a new screen. A failed background start returns its words to New agent and reports the failure.

## What is kept, and where

| Lifetime | Examples | What it is not |
| --- | --- | --- |
| Current control | Unsubmitted question edit, change requested on an approval, open menu or picker. | A saved message draft. |
| Current page | Undo timers, sending order, open panels, cached chats and live streams. | A lock on another tab. |
| Current tab, across reloads | Pending send ids and editable drafts; up to 30 chats in memory. | Proof that the agent is still working or that a queued item is still pending. |
| Device, until the sign-in ends | The page itself (`web/public/notifications.js`), the last list, approvals, models and projects, six recent chats without the largest, and what was written and the Worker does not have yet. The first group also goes after seven days without an answer from the Worker (agent default, not requested). At a detected sign-out, what was not sent moves to the tab. | The current state. Attachments that were still uploading are not kept. |
| Device | Preferences, remembered choices and folds. Some selections are kept as identifiers rather than names. | The same choice on every other device. |
| Worker | Conversation, open asks, model choice, approval records, latest drafts, schedules, watches and read position. | A local Undo timer or the contents of an unsubmitted form. |
| Sandbox or runner | Working files and processes. Sandbox backups have separate retention; a paired runner has its own files. | A substitute for an uploaded attachment or pushed commit. |

## Staying up to date

After the first visit the page opens from the device, without waiting for the network, and draws the last list from there. When a release is out, it first gets all of the newer page and then loads it, unless the owner has begun to do something. A first visit, or one after a sign-in, comes over the network: that document can include a list, workspace, models and an agent snapshot. The visible page normally refreshes list and approvals together every five seconds. The chat has a stream of its own and can open from a recent copy: the page fetches the likeliest next chats and those of the rows on screen ahead, and keeps the end of 12 recent ones on the device. “Reconnecting…” means the visible chat may be behind. A failed list read, or one that takes over six seconds, can leave the saved list and a notice with its age. The two views can disagree briefly. A fresh stream can report a parked tool or a stopped run before the next list read. Suggested replies require a matching, settled conversation. The end must have come into view on a visible page. [Read and unread](agent-states.md#unread-and-needs-you).

## Sign-in

“Sign in” after a lost session is not Retry of an unsent operation. A rejected action can leave a local error while earlier accepted work goes on remotely. A linked portal can need its own fresh sign-in. Notification permission belongs to a browser or installed copy, not to the conversation.

Source: `web/main.tsx`, `web/hooks.ts`, `web/swipe-back.ts`, `web/panel.tsx`, `web/kept.ts`, `web/draft.ts`, `web/unsent.ts`, `web/outbox.ts`, `web/shell.ts`, `web/held.tsx`, `web/settled.ts`, `web/page.css`, `src/web.ts`. Narrow Chrome, wide preview, offline browser and property tests; not physical phone, actual app suspension or browser storage eviction. [Verification](../verification/README.md).
