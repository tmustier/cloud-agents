# Navigation, layout and what is kept

Where the owner can be in the page, how they move, what the page remembers and where, and how it stays up to date. Other documents link here for addresses, "back", polling, the live link and sign-in.

## Addresses

The page is one screen whose address decides what shows beside (wide) or instead of (narrow) the list.

| Address | Shows | Title of the tab |
| --- | --- | --- |
| `/` | wide: the list and the new-agent screen. narrow: the list only | "Agents" |
| `/new`, `/new?project=<id or none>` | the new-agent screen, optionally in a project | "Agents" |
| `/a/<id>` | the chat | the agent's name |
| `/a/<id>#m<entry>` or `#m<entry>-<part>` | the chat, scrolled to that message, loading earlier ones if needed | the agent's name |
| `/a/<id>/changes` | Changes | the agent's name |
| `/a/<id>/desktop` | the sandbox's desktop | the agent's name |
| `/a/<id>/portal/<port>` | a portal | the agent's name |
| `/usage` | Usage | "Usage" |
| `/settings` | Settings | "Settings" |

Anything else shows the new-agent screen (wide) or the list (narrow). An address for an agent the reader cannot see shows a chat titled "Agent" whose link fails.

Not in the address, and so lost on reload or when shared: the filter, which folds are open (kept per device instead), the ⋯ sheet, any dialog, the palette, the picture viewer, the scroll position.

## Two layouts

Under 860 px the page is *narrow*: exactly one of list, chat, Changes, Desktop, portal, new agent, Usage, Settings is on screen. Moving forward slides the new screen in from the right; moving back slides it out (not with "reduce motion", not in browsers without view transitions). At 860 px and wider it is *wide*: the list is always on the left. From 1200 px, chat and one of Changes, Desktop or portal share the right; from 860 to 1199 px the panel replaces the chat while the list stays, so there are three layouts, not two.

Differences that follow directly from the layout (all others are listed in [cross-cutting/phone-and-desktop.md](../cross-cutting/phone-and-desktop.md)):

- Narrow has a back button in every inner screen's bar and a swipe from left to right that goes back (not from the outer 24 px, which belong to the browser; not from the message box, the desktop, a dialog, a field, or something that scrolls sideways; not while text is selected). It takes 35 % of the width, or a flick of at least 40 px.
- Narrow has a round "+" at the bottom right of the list; wide has a "+" in the list's bar. Both can be dragged onto a project.
- Narrow has the search magnifier in the bar; wide has ⌘K and the search field.
- On wide, clicking another agent while one is open *replaces* the history entry, so browser Back leaves the agents altogether rather than stepping through each one visited. On narrow each open is a new entry and the back button returns to the list.

## Back

"Back" is three behaviours behind one arrow:

1. If this screen was reached by a move inside the page, it is browser Back.
2. If the page was opened directly at this address (a link, a notification, a reload), it replaces the address with the list (or with the chat, from Changes, Desktop and a portal) so the owner is not thrown out of the app.
3. After archiving from the chat, the page goes "to the list": back if it came from the list, otherwise replace.

## What is kept, and where

| What | Where | Survives reload | Survives closing the tab | Follows to another device |
| --- | --- | --- | --- | --- |
| Agents, conversations, seen, pinned, projects, sharing, approvals | Worker | yes | yes | yes |
| Drafts (text, chips, uploaded files) | the tab at once; the Worker after 0.7 s of rest, and when the page is hidden | yes | yes, once saved | yes; adopted on opening a box that has not been touched |
| A message being sent | the tab ("leaving") | yes: it reappears in the box | no | no |
| The list as last read | the tab | yes | no | no |
| Up to 30 chats as last shown | the page's memory | no | no | no |
| Which groups, resting folds and child folds are open; the last model, project and repository chosen | the device, under a hash of the name, never the name | yes | yes | no |
| Filter, scroll position, open dialogs, "answered" flags, armed buttons | the page's memory | no | no | no |
| Notifications on or off | the browser's push subscription and the Worker | yes | yes | per device |

"Nothing its person wrote or named" is kept on the device for good; that is a stated rule in the code (`web/device.ts`) and the page deletes anything else it finds in the device's storage on start.

## Staying up to date

- **The list** is read whole every 5 seconds while the page is visible, at once when the page becomes visible, comes online or is restored from the back-forward cache, and after each of the page's own actions. Not while hidden. A failed read keeps the old list and shows a notice above the rows ("Can't reach the server.") until a read succeeds.
- **The open chat** has a live link. A snapshot arrives first, then updates, drawn at most every 80 ms. If nothing arrives for 45 seconds (the server pings every 15), or for 5 seconds at the moment the page is shown again, the link is reopened. After a failure it retries after 0.5 s, doubling to 15 s. A notice shows above the message box only for an error that was not the page's own doing; a chat that is merely reconnecting shows nothing.
- **A chat opened before** shows at once as this tab last had it, then is corrected when the snapshot arrives. The four most recent unread agents are fetched ahead so they open at once.
- **Approvals** are read when the list changes and some agent reports one waiting.
- **Models** are read once, and again after a sign-in to a provider changes.
- **Usage and Settings** are read when opened and when the page is shown again.

There is no "last updated" time, offline banner or connection indicator anywhere in the page.

## Sign-in

The page is behind a sign-in (Cloudflare Access with Google in the deployed product). When a request finds the sign-in has run out, the page forgets the kept list, chats and saved drafts and reloads itself to go through the sign-in again, at most once a minute and never while the cursor is in a field. If the reload does not help, the list shows the sign-in notice and the page keeps what the owner is typing.

Source: `web/hooks.ts` (`useRoute`, `go`, `back`, `toList`, `useAgents`, `useTimeline`, `useRead`, `useSignInAgain`), `web/main.tsx`, `web/swipe-back.ts`, `web/kept.ts`, `web/draft.ts`, `web/device.ts`, `web/agent-list.tsx` (row click), `src/agent.ts` (`STREAM_PING_MS`).

## Open questions and verification

- Read from code; hands-on checks of reload, hidden page, lost network and a second tab are recorded in [cross-cutting/interrupts.md](../cross-cutting/interrupts.md).
- A reconnecting or stale chat is indistinguishable from a live one.
- The filter is not in the address, so a notification or link cannot open "what needs me".
- On wide, replacing history between agents means there is no way back to the agent just left other than finding it in the list.

Verified against tmustier/cloud-agents commit `503c472`
