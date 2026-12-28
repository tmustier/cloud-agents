# The portal view and the Desktop: the sandbox's two windows

## Summary

An agent in a sandbox has a Linux machine with a desktop and a Chrome on it, and can run web servers there. The page gives the owner two windows into that machine:

- **The Desktop**, at `/a/<id>/desktop`: a live picture of the sandbox's whole screen that the owner can also click, scroll and type into. It exists for every one of the owner's own sandbox agents, always, with nothing for the agent to set up. It is how the owner takes over when a site wants a sign-in, a CAPTCHA or a payment (the agent is told to "stop there and ask your owner to do it in the desktop").
- **A portal**, at `/a/<id>/portal/<port>`: one web app from the sandbox, on a port the agent chose, shown in a frame as if it were an ordinary site. It exists only after the agent opened it with its `portal` tool and until it is closed.

Both are owner-only. Both wake the sandbox when opened. Both show *beside the chat* on a window of 1200 px or more and *instead of the chat* below that. Neither shows anything of the agent's state: not whether it is working, not what it last said. The sandbox itself (awake, asleep, replaced) has no indicator in either; the owner infers it from "Starting…" words.

How a portal comes to exist, its chip and its × are in [watches-schedules-portals.md](watches-schedules-portals.md). Addresses and "back" are in [navigation.md](../foundations/navigation.md).

## The simple case

**Desktop.** On a wide page the owner clicks the monitor icon ("Desktop") in the chat's title bar. A column opens to the right of the chat, headed by a back arrow and "Desktop". Its body is dimmed with "Starting the desktop…" in the middle for as long as the sandbox takes to wake and start its desktop (seconds if awake, up to about a minute and a half if it must be started). Then the picture appears, undimmed and letterboxed to fit: usually Chrome on whatever page the agent last had open. The owner clicks into it; from then on the mouse and every key go to the sandbox. They type a password into the site there, click back into the message box, and write "Signed in, go on."

**Portal.** The agent built a small app and its last answer says so; under it is a chip "▭ Weather app ×". The owner presses the chip's label. A column opens to the right (or, on a phone, a screen slides in) headed by a back arrow, "Weather app", and three icons: reload, copy address, open in a new tab. Below is the app, live, on a white background. The owner uses it like any site. The back arrow returns to the chat.

## The interaction, event by event

```mermaid
stateDiagram-v2
    state "Desktop" as D {
        [*] --> starting : opened (the sandbox is woken, the desktop started)
        starting --> live : the picture arrives
        starting --> failed : starting was refused or failed ("Trying again: reason")
        failed --> starting : retried by itself (0.25 s doubling to 5 s)
        failed --> live : a retry works
        live --> reconnecting : the picture's link drops ("Connecting again…")
        reconnecting --> live : back
        reconnecting --> failed : starting it again fails
        live --> held : the canvas is pressed or focused (mouse and keys go to the sandbox)
        held --> live : focus leaves the canvas
        live --> away : the page is hidden (the link is dropped on purpose)
        away --> reconnecting : the page is shown again
        [*] --> unsupported : the browser has no video decoder
    }
    state "Portal view" as P {
        [*] --> blank : opened, the list not yet read
        blank --> closed : the agent has no portal on this port ("This portal is closed. Ask the agent to open it again.")
        blank --> asking : the agent has it (a one-minute entrance address is asked for)
        asking --> framed : the frame loads the entrance address
        asking --> refused : the request fails (red notice, no frame)
        framed --> app : signed in to the portal, the server answers
        framed --> waking : nothing listens ("Starting title…", reloads itself every 2 s)
        waking --> app : the server listens (within 120 s)
        waking --> broken : it did not start ("… Reload to try again." with its last output)
        framed --> noCookie : the browser keeps no sign-in inside a frame (a line and "Open in a new tab")
        app --> closed : × on the chip, the agent closes it, archive, stop
        app --> asking : Reload
    }
```

### Starting

**Ways in.**

| | Desktop | Portal |
| --- | --- | --- |
| Wide, title bar | monitor icon, "Desktop" (tooltip and accessible name). Shown for the owner's own agent, not archived, not on a runner | none |
| Narrow | "More" (⋯) or the line under the title → the bottom sheet → the "Desktop" door, beside "Changes" | none |
| Under the conversation | none | the portal's chip label |
| Palette | "Show its desktop" (no shortcut key) | none |
| Address | `/a/<id>/desktop` | `/a/<id>/portal/<port>` |
| From the agent | nothing: the agent cannot open the Desktop for the owner or link to it; it can only say so in words | the tool's result tells the agent the public address `https://<agent id>-<port>.<portal domain><path>`, which it may put in its answer |

A portal can be opened only from its chip, and the chip is at the end of the conversation, so there is no way to a portal from the title bar, the sheet, the palette or the list.

**What decides the layout.** There are three widths, not two:

| Window | Desktop or portal shows |
| --- | --- |
| under 860 px (narrow) | alone on screen, slid in from the right; the list and chat are hidden |
| 860 to 1199 px | to the right of the list, **instead of** the chat |
| 1200 px and over | to the right of the chat, half the remaining width each, with a line between |

Seen in the preview at 390×844 (alone), 1000×800 (list and portal, no chat), 1440×900 (list, chat, pane).

Only one of Changes, Desktop and a portal can be open: each is a different address of the same agent. Opening one while another shows replaces it and adds a history entry.

**What is decided at that instant.** For the Desktop: the page asks the Worker to start the desktop (waking the sandbox), with up to 90 seconds to answer, then opens two connections, one for the picture and one for input. For a portal: if the list already shows a portal on that port, the page asks the Worker for an entrance address, valid for one minute, and puts it in a frame; the title is the portal's. If the list has no such portal, nothing is asked.

Source: `web/chat.tsx` (`hasDesktop`, the title bar, the sheet's "doors", `useOffered`), `web/hooks.ts` (`useRoute`), `web/main.tsx`, `web/page.css` (`.agent[data-beside]`, `@media (width >= 1200px)`), `web/desktop.tsx`, `web/portal.tsx`, `web/api.ts` (`DESKTOP_TIMEOUT_MS`, `openPortal`), `src/portal-tool.ts`.

### Ending at once

- **Desktop in a browser without a video decoder:** "This browser can't show it. Use a current Chrome, Edge or Safari." Nothing is started.
- **Desktop of an agent on a runner**, reached by address: "Trying again: this agent works on a runner", retried without end.
- **Desktop of someone else's shared agent**, reached by address: the screen opens and says "Trying again: only its owner can do this", retried without end. The button is not offered to a member, but the address is not refused by the page (seen in the preview with a stand-in error; the wording is read from `src/index.ts`).
- **Portal that is not open** (never opened, closed, or the agent is archived or shared): the header says "Portal" with only the back arrow, and the body says "This portal is closed. Ask the agent to open it again." Nothing is asked of the Worker.
- **Portal or Desktop of an agent the list does not have:** for a portal the page draws nothing at all. On a narrow page that is a completely blank screen with no bar and no back button (seen in the preview at 390×844 for `/a/nope/portal/5173`: `pictures/waking/portal-of-unknown-agent-is-blank-390.png`). The Desktop screen is drawn regardless and fails as above.

### Becoming a run

There is no agent run in either window. The moment of commitment is the sandbox waking, which costs the owner machine time and cannot be seen or taken back from here: closing the window does not put the sandbox to sleep; it sleeps by itself after 30 minutes without activity.

**Desktop.** Opening it starts the sandbox if need be, restoring its files from the last backup, and starts the desktop programs. The owner's input counts as activity and keeps the sandbox awake. Whatever the owner does there (files downloaded, sign-ins in Chrome's profile) is saved when they leave.

**Portal.** The frame first goes to `https://signin.<portal domain>/?ticket=…&to=…`, which trades the one-minute ticket for a sign-in to that one portal lasting 24 hours and sends the frame on to the app. If the sandbox is asleep or the server is not running, the first page request starts the sandbox and runs the agent's `command` again; the frame shows "Starting *title*…" centred on a plain page that reloads itself every 2 seconds until the server listens. The agent is not woken by any of this and is not told the owner looked.

> Technical note: a portal is addressed as its own host (`<agent id>-<port>.<domain>`), so the app sees itself at the root of a site, and sees every request as `http://localhost:<port>`. The Worker strips the visitor's identity, the service's own tokens and the portal's sign-in cookie from what the app receives, lets only the page frame it, and refuses requests another site makes with the session ("Sent from another site.").

### While the agent works

Whether the agent is working makes no difference to either window, and neither says whether it is.

**Desktop, watching.** The picture updates live. A slow connection skips frames rather than falling behind. On a page of 1200 px or more the chat beside it goes on updating, so the owner can watch the agent's steps on the left and its Chrome on the right. Below 1200 px the chat is hidden; to see what the agent says the owner goes back.

**Desktop, using it.**

| Input | With a pointer and keyboard | With touch |
| --- | --- | --- |
| Taking control | Pressing or focusing the picture gives it the mouse and keyboard. There is no button, banner or border that says control is taken | A tap is a click where it landed |
| Pointer | moves, clicks, drags as on the sandbox's screen, scaled to the picture | one finger dragged more than 10 px scrolls the sandbox's page (it does not move the pointer or drag); there is no way to drag, right-click, hover or select text by touch |
| Wheel | scrolls the sandbox, not the page | two fingers pinch to zoom the picture, 1× to 5×, and move it; the zoom is of the picture only and is forgotten on leaving |
| Keys | every key goes to the sandbox while the picture has focus. On a Mac, ⌘ is sent as Ctrl, so ⌘C, ⌘V, ⌘A, ⌘T do there what they do at home | the bar has a keyboard button ("Keyboard", shown only on devices with a coarse pointer, disabled until the picture is live). Pressing it opens the on-screen keyboard and what is typed goes to the sandbox |
| Clipboard | synchronised with the sandbox's automatically in both directions, where the browser allows it | the same |
| Sound | none | none |

**Shortcuts while the Desktop has focus.** None of the page's. While the focused element is inside the Desktop's screen the page's key handler stands down entirely: ⌘K / Ctrl+K does not open the palette, ⌘⇧E does not archive, the next-agent and previous-agent keys do nothing, Escape goes to the sandbox. There is no key that gives the keyboard back; the owner clicks somewhere outside the picture (the message box, the list). Read from `web/palette.tsx` (`toRun`: `focus === "desktop"` returns nothing) and `web/shortcuts.ts` (`focusOf`); not exercised, because no real desktop was available.

On a narrow page the swipe from the left that goes back does not start on the Desktop's screen, so that dragging there scrolls the sandbox instead; it works from the bar. The same swipe cannot start inside a portal's frame either, because touches inside a frame never reach the page (inference; not seen).

**Portal, using it.** It is the app. Inside the frame the app may run scripts, submit forms, open dialogs, download files, open pop-ups (which leave the frame), write to the clipboard and go full screen; it may not navigate the page around it. Links inside stay inside. The header's three controls:

- **Reload** asks for a fresh entrance address and rebuilds the frame at the portal's start path. It is the way to restart a server that died and to get past an expired sign-in. Whatever state the app had in the frame is lost. Disabled while the request is in flight.
- **Copy address** copies the portal's public address (`https://<agent id>-<port>.<domain><path>`), which works only in a browser signed in to the page as the owner.
- **Open in a new tab** opens `/portal/<agent id>/<port>` on the page's own site, which signs the browser in to the portal and lands on it full-size, outside the page.

The header shows the title only. It does not show the address the app is at, a loading state, or which agent it belongs to; on a narrow page nothing on screen names the agent.

**Meanwhile, elsewhere.** The agent can restart the server (opening the same port again restarts it; the frame's connections are cut and the app must be reloaded by hand), close the portal, or be archived. The owner can do all of those from another device.

### When it ends

**Leaving.** The back arrow ("Back to the chat" on both) returns to where the owner came from if they came from inside the page, otherwise to the chat. Leaving the Desktop closes its connections and triggers a save of the sandbox's files. Leaving a portal removes the frame; the server keeps running, and what portals changed on disk is saved 90 seconds after their last use.

**The portal closes under the owner.** When the owner presses × on the chip, the agent closes it, or the agent is archived or stopped as a whole, the list's next read drops the portal, and the open view changes to "Portal" and "This portal is closed. Ask the agent to open it again." with the frame removed. Seen in the preview at 1440×900: the pane stays open beside the chat with that line (`pictures/waking/portal-closed-pane-stays-1440.png`). There is no button there to ask the agent; the owner goes back and writes.

**The Desktop's link ends.** "Connecting again…" over the dimmed last picture, retried by itself from a quarter of a second, doubling to 5 seconds, for as long as the screen is open. If starting it again fails the words become "Trying again: *reason*". Seen in the preview at 1440×900 and 390×844 with the preview's own refusal as the reason (`pictures/waking/desktop-trying-again-1440.png`); in the offline Worker the reason was "This Worker runs without containers, so agents have no sandbox here. An agent on a runner works."

**Words the owner can meet, all of them.**

| Where | Words | When |
| --- | --- | --- |
| Desktop | "Starting the desktop…" | from opening until the first picture |
| Desktop | "Connecting again…" | the picture was live and its link dropped, or the page was hidden and is shown again |
| Desktop | "Trying again: *reason*" | starting failed; reasons include "this agent works on a runner", "only its owner can do this", "the desktop did not answer", "The desktop did not start", a time-out, "Can't reach the server." |
| Desktop | "This browser can't show it. Use a current Chrome, Edge or Safari." | no video decoder |
| Portal view | "This portal is closed. Ask the agent to open it again." | the list has no such portal |
| Portal view | red notice with the Worker's reason, e.g. "This portal is closed." or "Can't reach the server." | asking for the entrance address failed |
| Inside the frame | "Starting *title*…" | nothing listens yet; reloads every 2 s |
| Inside the frame | "*why* Reload to try again." and the server's last output (up to 4,000 bytes) | the command did not come up: "The command ended without listening on port *n*.", "After 120 seconds nothing listens on port *n*.", "The server listens on localhost alone, which a portal can't reach. Have it listen on 0.0.0.0, port *n*, for example with --host 0.0.0.0." |
| Inside the frame | "This portal is closed." | closed while the frame was open and the frame asks again |
| Inside the frame | "This browser doesn't keep the portal's sign-in inside another page." and a link "Open in a new tab" | the frame arrives without a valid portal sign-in: the browser blocks cookies in frames, **or the 24-hour sign-in ran out** |
| Inside the frame | "This link has expired." and a link "Open the portal" | the entrance address was used after its minute |
| Inside the frame | "There is no portal here." | a malformed portal address |
| To the app's own requests | "The app isn't running. Reload the page to start it." (503) | the sandbox slept under an open tab; background requests do not wake it, only a page load does |
| To the app's own requests | "Sign in to this portal first." (401) | no sign-in and not a page load |

The words inside the frame are plain centred text on the browser's default background, light or dark by the system, while the frame's own background is always white; they look unlike the rest of the page.

Source: `web/desktop.tsx` (`said`), `clients/pi-roam/desktop-session.ts` (`DesktopSession`, `touches`, `wheel`, `MAX_ZOOM`, `TAP_PX`), `clients/pi-roam/vendor/waymote/waymote.js` (reconnect delays, control on focus), `web/portal.tsx` (`MAY`, `open`), `src/portals.ts` (`answerPortal`, `enter`, `entrance`, `notePage`, `TICKET_SECONDS`, `SESSION_SECONDS`, `toApp`, `toVisitor`), `src/portal-server.ts` (`serve`, `open`, `close`, `START_SECONDS`, `LOG_BYTES`, `startProblem`), `src/portal-jobs.ts` (`QUIET_MS`), `src/agent.ts` (`startDesktop`, `#openDesktop`), `src/sandbox.ts` (`startDesktop`, `visit`, `INACTIVITY_TIMEOUT_MS`), `src/index.ts` (the `desktop` and `portals` routes, `serveWeb` for `/portal/…`), `web/shortcuts.ts`, `web/palette.tsx`, `web/swipe-back.ts` (`NOT_FROM`), `test/portals.test.ts`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: alone on screen; Desktop reached through the bottom sheet; the keyboard button shows on touch devices. 860 to 1199 px: instead of the chat, beside the list; Desktop from the title bar. 1200 px and over: beside the chat. Touch changes the Desktop's input (tap, one-finger scroll, pinch) wherever it is. | Crossing 1200 px shows or hides the chat beside an open window at once; crossing 860 px shows or hides the list. The Desktop's picture rescales; its connection is kept. A pinch zoom is kept until the screen is left. |
| The agent's state | Neither window differs for working, at rest, or needs you, and neither shows which it is. Stopped as a whole: portals were closed; the Desktop still opens and starts the sandbox again. Archived: no Desktop button and no portals; `/a/<id>/desktop` typed by hand still draws the screen and asks the Worker to start the desktop (the Worker does not check for archived; read from `src/agent.ts` `startDesktop`, not seen). | The agent starting or ending a run changes nothing here. The agent closing the portal or restarting its server shows as above. |
| Whose agent | Own only. A member's copy of the row has no portals and the title bar no Desktop button; by address a member gets "This portal is closed. Ask the agent to open it again." (which is not the reason) and "Trying again: only its owner can do this". | No effect. |
| Kind of agent | In a sandbox: both. On a runner: no Desktop button, no `portal` tool. A child agent has its own Desktop and portals like any agent. Project and repository change nothing. The installation needs a portal domain for portals to exist at all. | No effect. |
| Keys held | Desktop with focus: every key, including Escape and ⌘/Ctrl combinations, goes to the sandbox (⌘ as Ctrl on a Mac); the page's shortcuts are off. Portal with focus inside the frame: keys go to the app; the page's shortcuts do not fire because the page does not receive them (inference). Focus elsewhere: the page's shortcuts as usual. | Clicking out of the picture or frame returns keys to the page. |

## Cancel and interrupt

Neither window turns into a run. "Before it becomes a run" is read as "while it is opening" (Desktop: "Starting the desktop…"; portal: asking, signing in, "Starting *title*…"), and "While the agent works" as "while it is open and in use", whether or not the agent is working.

| Event | While it is opening | While it is open and in use |
| --- | --- | --- |
| Stop | The Stop button is in the message box, visible only where the chat is beside (1200 px and over). Stopping the run changes nothing here: the sandbox keeps starting. "Stop it and its agents" shuts the sandbox down and closes every portal: the Desktop goes on retrying and starts the sandbox again by doing so; the portal view turns to "This portal is closed…". | The same. A stop of the run kills the agent's tools, not the desktop or a portal's server. Stopping the agent while the owner is typing in the Desktop cuts the picture ("Connecting again…") and the retry wakes the sandbox the stop just shut down. |
| Sending another message meanwhile | Possible only at 1200 px and over. No effect on the window. | The same. Typing in the message box takes keys back from the Desktop. |
| Going elsewhere in the page | Leaving the Desktop ends its connections; the start request already sent still wakes the sandbox. Leaving a portal drops the frame. Another agent: the window closes with the chat (wide replaces the address; the pane does not follow to the new agent). | The same. Anything typed into the app or the sandbox stays there; anything in the frame's memory is lost. Coming back starts over: "Starting the desktop…", or a new entrance and a reloaded app. |
| The agent finishes, asks or fails while the owner is in the middle of this | Not shown here. Below 1200 px the owner learns of it only by going back, or by a notification. | The same. An owner working in the Desktop below 1200 px cannot see the agent's question; nothing in the Desktop's bar carries the back button's "*N* with news" count. |
| An approval or another agent's question arrives | Approval cards are above the list (visible from 860 px) and in the chat (visible from 1200 px). Narrow: not visible from here. | The same. |
| The agent is woken by something else | No effect on the window. A woken agent uses the same Chrome the owner is looking at: both can click in it at once, and nothing arbitrates. | The owner sees the page under their hands change as the agent drives it, with no sign in the Desktop that the agent is now working. |
| Reload | The address is kept, so the same window reopens. Desktop: starts over. Portal: until the list is read the pane is absent (blank on narrow); with a list kept by this tab from before the portal existed it first says "This portal is closed…" and then opens when the list is read (seen in the preview at 1000×800). Afterwards the back arrow goes to the chat by replacing the address, since the page was opened here. | The same. The app is reloaded at its start path, not where the owner was in it. |
| The page is hidden or closed and shown again | Desktop: the connection is dropped on purpose while hidden ("An open connection keeps the sandbox running, so a page nobody sees holds none") and reopened when shown, with "Connecting again…". Portal: the frame stays as it is. | Desktop: the same; if the sandbox slept meanwhile, reconnecting wakes it. Portal: if the sandbox slept, the app's own requests get 503 "The app isn't running. Reload the page to start it." and the app shows whatever it shows for that; the header's Reload fixes it. After 24 hours the frame's next page load shows the "doesn't keep the portal's sign-in" line. |
| The network is lost, the server can't be reached, or the stream goes silent | Desktop: "Trying again: Can't reach the server." (or the 90-second time-out), retried up to every 5 s. Portal: a red notice under the header and no frame; Reload tries again. | Desktop: the picture freezes, then dims with "Connecting again…"; keys pressed meanwhile are lost. Portal: the app's own behaviour; the page shows nothing. |
| The sign-in runs out | Both requests fail with the sign-in notice and the page reloads itself to sign in (not while a field has focus; the Desktop's picture is not a field). | The page's sign-in running out does not cut an open Desktop connection or a portal session at once; the next reconnect or the next entrance request fails. The portal's own 24-hour sign-in is separate and shows the misleading line above when it ends. |
| The same agent is open on a second device or tab, or another member prompts it | Two Desktops on one sandbox both show the same screen. Two portal views are two visitors to the same server. | Two people's (or two tabs') mice and keys go to the one desktop together. A member cannot open either. |
| The target changes underneath | Archived: portals closed ("This portal is closed…"); the Desktop button goes, an open Desktop keeps its connection and can keep the sandbox of an archived agent awake (read, not seen). Restored: portals do not come back. Renamed, moved: no effect; the window shows no name anyway. Stopped by its parent: as "stop the agent". Sandbox replaced: the Desktop reconnects to a fresh desktop on the restored files, so open windows and anything not saved in the sandbox are gone; a portal's server is started again by the next page load, "Starting *title*…". | The same. |
| The window changes | See Variants. | On a phone the on-screen keyboard shrinks the page, and the picture rescales into what is left. A cancelled touch counts as a lifted finger without a click. |

Source: `clients/pi-roam/desktop-session.ts` (the `visibilitychange` handler, `up` for `pointercancel`), `web/hooks.ts` (`back`), `web/chat.tsx`, `src/agent.ts` (`stop`, `startDesktop`), `src/portal-server.ts`, `src/control.ts` (`archive`, `setPortals`).

## Interactions with other systems

**Access and sharing.** Owner only, enforced by the Worker: starting the desktop, its two connections, and opening or closing a portal are refused to a member ("only its owner can do this"), and a portal's host accepts only a browser that signed in through the owner's page. Sharing an agent to prompt does not share its Desktop or portals. The agent is told "Only your owner can open the address, after signing in".

**What is kept, and where.** The Worker: which portals are open (port, title, path, command), with the agent. The sandbox: the desktop's state and Chrome's profile, saved with the sandbox's files. The browser: the portal's sign-in cookie for 24 hours, per portal, and the app's own cookies. This tab: nothing; the Desktop's zoom and the frame's state are in the page's memory and gone on leaving.

**Parents and children.** Each agent has its own sandbox, Desktop and portals. A parent's Desktop does not show its children's machines. Nothing lists a family's portals in one place.

**Archived agents.** No portals (closed at archive, not reopened on restore). No Desktop button, though the address still answers.

**Offline and reconnection.** The Desktop reconnects by itself and says so. A portal view does not notice; the app inside does or does not.

**Other devices and members.** Several viewers of one Desktop share one pointer and keyboard. A portal behaves like any site opened twice.

**Notifications and unread.** None. Opening either marks nothing as seen. Below 1200 px the owner using the Desktop is cut off from the page's signals except the tab title and pushes.

**Slack, the command line and Pi.** Slack has neither. The CLI has `cloud-agents shell <id>` ("Open a terminal in the agent's sandbox, waking it") rather than the Desktop, and no portal command. Pi has the Desktop as a side pane of a cloud session (`desktop-pane.tsx`, the same `DesktopSession`) and no portal view; see [interfaces/pi-plugin.md](../interfaces/pi-plugin.md).

**Phone and desktop.** Entry differs (title bar against bottom sheet for the Desktop; the chip for a portal on both). Layout differs at 860 and 1200 px. Touch gets tap, scroll and pinch but no drag, right-click or hover in the Desktop. The keyboard button exists only for touch.

**Keyboard and assistive technology.** The Desktop is a canvas named "The agent's desktop" in tab order; its status words are a live region (`role="status"`). Nothing in it is readable by a screen reader, and once it has focus Tab and Escape go to the sandbox, so a keyboard-only user cannot leave it (read from code, not exercised). The portal is a frame titled with the portal's title; its header buttons are named "Back to the chat", "Reload", "Copy address", "Open in a new tab".

## Edge cases

- **"Back to the chat" does not always go to the chat.** With the Desktop open, pressing a portal's chip opens the portal in its place; the portal's back arrow then returns to the Desktop, because back means "the previous address". Seen in the preview at 1440×900: Desktop → chip → back ended at `/a/pull/desktop`.
- **The Desktop button does not toggle.** The Changes control in the same bar opens and closes Changes; pressing "Desktop" again while it is open does nothing. It also has no pressed state.
- **Opening the same port again** restarts the server. An open frame is not told; it shows whatever the app does when its connections drop.
- **A portal cannot call another portal**, as each is its own site with its own sign-in; the agent is told to have one server pass calls on.
- **An app that sets `X-Frame-Options` or `frame-ancestors`** is still shown: the Worker removes them and allows the page alone.
- **Pop-ups and downloads** from a portal leave the frame; a pop-up to the same portal opens it as a top-level tab, signed in.
- **A sandbox with nothing on its screen** (no Chrome opened yet) shows an empty desktop; nothing says the agent has not used it.
- **No portal domain configured:** typing `/a/<id>/portal/<port>` answers the raw text `{"error":"unauthorised"}` instead of the page (seen in the offline Worker), because addresses containing `/portal` are not treated as the page's without one.
- **Copy address** appears only once the first entrance address has been received, so it is missing while the request is in flight or failed.
- **The title can be anything the agent wrote**, or "Port 5173" if it wrote none.

## Open questions and verification

Seen:

- Preview at 1440×900, 1000×800 and 390×844: the portal beside the chat, instead of it, and alone; its header and frame; the closed line after ×; the stale-list "closed" flash after a reload; the blank screen for an unknown agent; the Desktop screen in its failing state ("Trying again: …", dimmed), on wide and through the bottom sheet's "Desktop" door on narrow; Desktop reachable by address for a shared and for an archived agent; Desktop → portal chip → back returning to the Desktop.
- Offline Worker: the Desktop's failure words with a real refusal; the raw JSON for a portal address without a portal domain.

Not seen, read from code: a live Desktop picture and everything about using it (focus taking the keyboard, shortcuts standing down, ⌘ as Ctrl, clipboard, touch gestures, the keyboard button, pinch zoom); the whole portal sign-in (ticket, 24-hour session, the cookie-blocked line, the expired link); "Starting *title*…" and the failure page with a log; the sandbox being woken, slept or replaced under either window. The preview has no desktop and serves the portal's frame from its own origin; the offline Worker runs without containers.

Looks wrong (each is in `raw/waking.md`):

- Below 1200 px the Desktop and a portal replace the chat, so the owner cannot see or answer the agent while using its machine; the glossary says "wide" shows them beside.
- Once the Desktop has focus there is no keyboard way out and no sign that keys are captured.
- An expired portal sign-in is reported as the browser not keeping sign-ins in frames.
- A member or an archived agent's portal address says "closed, ask the agent to open it again".
- A portal address for an agent the list lacks is a blank screen with no way back on a phone.
- "Back to the chat" can go to the Desktop.
- Opening either window wakes the sandbox with nothing to say so, and the Desktop of a stopped or archived agent starts its sandbox again.
- The Desktop screen retries for ever on errors that cannot change ("works on a runner", "only its owner").
- The agent and the owner share one pointer in the Desktop with nothing to show who is driving.
- Neither window shows the agent's state or name; a portal has no entry point other than a chip at the end of the conversation.
- The Desktop button does not toggle while Changes does.
- Touch has no drag, right-click or text selection in the Desktop.

Verified against tmustier/cloud-agents commit `503c472`
