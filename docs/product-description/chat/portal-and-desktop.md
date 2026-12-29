# The portal view and the Desktop

## Summary

The Desktop shows the agent’s whole cloud machine. A portal opens one app served by that machine in the owner’s browser. Both are for the owner and can wake a sleeping sandbox. Neither is a second agent conversation. [A downloaded file or live HTML page](made-things.md) can be kept without keeping a server running.

## The simple case

On a phone press “Desktop” in the bar. An agent can also put its screen into the conversation, where a press opens the Desktop. On a wide screen press the monitor in the bar. The owner can watch the same Chrome the agent uses and take over a step. To see just the app, open the named portal under the conversation. Leaving the panel is not the same as closing the portal with its cross. “Chat”, beside it in the bar of a phone, returns to the conversation. The Chrome profile is chosen here too.

## The interaction, event by event

### Starting

| Window | What stays visible |
| --- | --- |
| Under 860 px | The panel, in place of the chat and the list. |
| 860–1199 px | List and panel, in place of the chat. |
| At least 1200 px | List, chat and a panel alongside it. Files, Desktop and portals can be tabs of the same space. |

Addresses are `/a/<agent>/desktop` and `/a/<agent>/portal/<port>`. The wide Desktop button toggles the view. A portal can also open at its own signed-in address. Visiting a stale address is not permission to show the last frame from someone else’s session.

### Ending at once

An archived desktop says “Restore this agent to use its desktop.” A runner has no cloud desktop. A shared conversation has no owner desktop access. These are [unavailable states](../pictures/current/desktop-archived.png), not failed connections to retry forever. A portal with no matching registration says “No portal is open at this address. Check the link or ask the agent to open it.” A member is told the owner can open it. With no portal domain the page offers an explanation and a way back; an API request can still fail as JSON.

### Becoming a session

The Desktop starts a screen stream and an input connection. Before the first picture it says “Starting the desktop…”. A browser without a suitable video decoder cannot show it. When an eligible session loses its connection, it can say “Connecting again…” or “Trying again:” with the reason, and retry. The owner and agent share one session, not independent pointers.

The portal requests an entrance address and opens it in a frame. The app gets its own host. The short-lived entrance link and the browser’s longer sign-in are separate. “This link has expired.” can lead back through Open the portal. “Sign in to this portal again.” with “Open in a new tab” can mean either that the sign-in expired or that the frame has no usable cookie. Reload on the panel requests a fresh entrance and returns to the start path. “Copy address” copies an address, not a transferable login.

### While the agent works

**Desktop, watching.** The picture updates live. A slow connection skips frames rather than falling behind. On a page of 1200 px or more the chat beside it goes on updating, so the owner can watch the agent's steps on the left and its Chrome on the right. Below 1200 px the chat is hidden; to see what the agent says the owner goes back.

**Desktop, using it.**

| Input | With a pointer and keyboard | With touch |
| --- | --- | --- |
| Taking control | Pressing or focusing the picture gives it the mouse and keyboard. There is no button, banner or border that says control is taken | By default a tap clicks where it landed in the picture, even after zooming. A tap in the empty margin does not click the desktop |
| Pointer | moves, clicks, drags as on the sandbox's screen, scaled to the picture | the pointer follows the finger; sliding scrolls. Switch to Trackpad to move the pointer relatively, use Hold to drag, or tap with two fingers to right-click. The page remembers the mode |
| Wheel | scrolls the sandbox, not the page | two fingers pinch to zoom the picture, 1× to 6×, and move it; the zoom is of the picture only and is forgotten on leaving |
| Keys | every key goes to the sandbox while the picture has focus. On a Mac, ⌘ is sent as Ctrl, so ⌘C, ⌘V, ⌘A, ⌘T do there what they do at home | tapping a recognised text field in maximised Chrome asks the phone to open its keyboard. Use the keyboard button for other apps, smaller windows or embedded forms the viewer can’t identify |
| Clipboard | the browser can synchronise copied text and pass a paste to the sandbox | tap Paste to insert text directly, without copying it onto the sandbox clipboard. If the browser denies access, hold in the box that appears and choose Paste |
| Sound | none | none |

**Shortcuts while the Desktop has focus.** None of the page's. While the focused element is inside the Desktop's screen the page's key handler stands down entirely: ⌘K / Ctrl+K does not open the palette, ⌘⇧E does not archive, the next-agent and previous-agent keys do nothing, Escape goes to the sandbox. There is no key that gives the keyboard back; the owner clicks somewhere outside the picture (the message box, the list). Read from `web/palette.tsx` (`toRun`: `focus === "desktop"` returns nothing) and `web/shortcuts.ts` (`focusOf`); not exercised, because no real desktop was available.

On a narrow page the swipe from the left that goes back does not start on the Desktop's screen, so that dragging there scrolls the sandbox instead; it works from the bar. The same swipe cannot start inside a portal's frame either, because touches inside a frame never reach the page (inference; not seen).

**Portal, using it.** It is the app. Inside the frame the app may run scripts, submit forms, open dialogs, download files, open pop-ups (which leave the frame), write to the clipboard and go full screen; it may not navigate the page around it. Links inside stay inside. The header's three controls:

- **Reload** asks for a fresh entrance address and rebuilds the frame at the portal's start path. It is the way to restart a server that died and to get past an expired sign-in. Whatever state the app had in the frame is lost. Disabled while the request is in flight.
- **Copy address** copies the portal's public address (`https://<agent id>-<port>.<domain><path>`), which works only in a browser signed in to the page as the owner.
- **Open in a new tab** opens `/portal/<agent id>/<port>` on the page's own site, which signs the browser in to the portal and lands on it full-size, outside the page.

The app itself can navigate or ask for access to the clipboard. Reloading the frame can lose unsaved app state. A command saved with the portal may run again when the sleeping machine is woken. If nothing is listening, the app can show “Starting …” and refresh while the command comes up. A failed start can show the last output and suggest Reload. A background request can return “The app isn’t running” without starting the whole machine.

### When it ends

Closing the view leaves the portal registered. Closing the portal, stopping its agent as a whole or archiving it ends the registration. Existing content can remain in a tab until it next asks the server. Hiding the Desktop drops its live link; reopening can reconnect. Neither leaving the panel nor losing the picture undoes clicks already sent to the machine.

Source: `web/chat.tsx`, `web/panel.tsx`, `web/desktop.tsx`, `web/portal.tsx`, `web/hooks.ts` (`showInstead`), `clients/pi-roam/desktop-session.ts`, `src/portals.ts`, `src/portal-server.ts`, `src/portal-tool.ts`, `src/index.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | A narrow screen trades the conversation for the viewer. | Resizing can reveal the chat beside it; touch does not offer all remote inputs. |
| State | An eligible agent need not be generating text. | A new answer or a quiet agent does not close the panel. Archive changes availability. |
| Access | Owner only, including for a copied link. | The app’s own sign-in is separate from signing into this service. |
| Kind | Cloud desktop and server, not a runner’s personal screen. | Replacing the sandbox can restart the app without restoring its unsaved process state. |
| Keys | Page shortcuts outside the viewer. | A focused desktop sends keys remotely. A focused app frame can handle its own keys. |

## Cancel and interrupt

| Event | What to expect |
| --- | --- |
| Stop or another message | The square stops the model run. Family Stop can stop the machine. A message, approval, question or wake can change what the agent does on the same screen. |
| Back, list or another panel | Leaving a view is not cancellation of the app or agent. A panel’s Back names the chat; browser Back uses history. |
| Reload, hide, close | The current picture and app form are not agent drafts. The connection is remade as needed. |
| Loss of network or session | Desktop reconnects where possible. A portal can ask for a fresh entrance or sign-in. A paused frame is not evidence the machine stopped. |
| Other device, archive, rename, move | Both visitors can act on the same machine. Names can change without changing the route. Restoring the chat does not recreate its former portal. |
| Resize, keyboard or cancelled touch | Display size and focus affect input. A cancelled page gesture cannot undo a pointer event already handed off. |

## Interactions, edge cases and verification

The machine can be running without the agent working and vice versa. A loading state does not measure machine cost. Only the chat gives a durable account of the work, and it need not contain an action the owner performed manually on the desktop. Previewed the three widths, unavailable links and archived Desktop. Tested portal routing, sessions and expired entrances with synthetic inputs. No full 24-hour cookie wait, physical phone gesture pass or remote clipboard round trip. [Waking verdicts](../verdicts/waking.md).
