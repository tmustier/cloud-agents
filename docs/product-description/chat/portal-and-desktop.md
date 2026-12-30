# The portal view and the Desktop

## Summary

The Desktop shows the agent’s whole Cloudflare cloud machine, including Chrome. A portal opens one web app served by that machine in the owner’s browser. Both are for the owner and can wake a sleeping sandbox. Neither is a second agent conversation. [A downloaded file or live HTML page](made-things.md) can be kept without keeping a server running.

**Sandbox provider differences.** Only **Cloudflare** sandboxes provide the Desktop, Chrome profiles and public portals/previews. Agents running on **E2B** or **Sailbox** sandboxes pause with memory and processes when idle, and have proxied HTTP(S), GitHub, built-in skills (`/opt/skills`) and knowledge base access, but have no Desktop, Chrome profiles or public portals. During an active sandbox trial, an E2B or Sailbox agent automatically moves to Cloudflare if it calls `desktop_start`, shows a desktop (`ui`), uses browser sign-in/secret tools (`connect_account`, `keep_secret`, `type_secret`), opens a preview/portal, selects a Chrome profile, enables network routing or uses Antigravity (its workspace moves with it; running programs do not; shell commands and `/opt/skills` never trigger a move). A paired **runner** also has no cloud Desktop or cloud portal.

Source: `src/sandbox-provider.ts`, `src/agent.ts`.

## The simple case

On a phone press “Desktop” in the bar. An agent can also put its screen into the conversation via `ui` (`kind: "desktop"`), where a press opens the Desktop. On a wide screen press the monitor icon in the bar. The owner can watch the same Chrome the agent uses and take over a step—such as a visual puzzle, QR code or sign-in. To see just a web app the agent started, open the named portal under the conversation. Leaving the panel is not the same as closing the portal with its cross. “Chat”, beside it in the bar of a phone, returns to the conversation. The Chrome profile is chosen in the Desktop header too.

## The interaction, event by event

### Starting

| Window | What stays visible |
| --- | --- |
| Under 860 px | The panel, in place of the chat and the list. |
| 860–1199 px | List and panel, in place of the chat. |
| At least 1200 px | List, chat and a panel alongside it. Files, Desktop and portals can be tabs of the same space. |

Addresses are `/a/<agent>/desktop` and `/a/<agent>/portal/<port>`. The wide Desktop button toggles the view. A portal can also open at its own signed-in address. Visiting a stale address is not permission to show the last frame from someone else’s session.

### Ending at once

An archived desktop says “Restore this agent to use its desktop.” A runner, E2B or Sailbox sandbox has no cloud desktop (unless a trial machine moves to Cloudflare). A shared conversation has no owner desktop access. These are unavailable states, not failed connections to retry forever. A portal with no matching registration says “No portal is open at this address. Check the link or ask the agent to open it.” A member is told the owner can open it. With no portal domain the page offers an explanation and a way back; an API request can still fail as JSON.

### Becoming a session

The Desktop starts a screen stream and an input connection. Before the first picture it says “Starting the desktop…”. If the sandbox is asleep, the view can offer **Wake desktop**. A browser without a suitable video decoder says “This browser can't show it. Use a current Chrome, Edge or Safari.” When an eligible session loses its connection, it says “Connecting again…” or “Trying again:” with the reason, and retries. The owner and agent share one session, not independent pointers.

The portal requests an entrance address and opens it in a frame. The app gets its own host. The short-lived entrance link and the browser’s longer sign-in are separate. “This link has expired.” can lead back through Open the portal. “Sign in to this portal again.” with “Open in a new tab” can mean either that the sign-in expired or that the frame has no usable cookie. Reload on the panel requests a fresh entrance and returns to the start path. “Copy address” copies an address, not a transferable login.

### While the agent works

**Desktop, watching.** The picture updates live. A slow connection skips frames rather than falling behind. On a page of 1200 px or more the chat beside it goes on updating, so the owner can watch the agent's steps on the left and its Chrome on the right. Below 1200 px the chat is hidden; to see what the agent says the owner goes back.

**Desktop, using it.**

| Input | With a pointer and keyboard | With touch |
| --- | --- | --- |
| Taking control | Pressing or focusing the picture gives it the mouse and keyboard. There is no button, banner or border that says control is taken | By default a tap clicks where it landed in the picture, even after zooming. A tap in the empty margin does not click the desktop |
| Pointer | moves, clicks, drags as on the sandbox's screen, scaled to the picture | the pointer follows the finger; sliding scrolls. Switch to Trackpad to move the pointer relatively, use Hold to drag, or tap with two fingers to right-click. The page remembers the mode (`cloud-agents.desktop-touch-mode`) |
| Wheel | scrolls the sandbox, not the page | two fingers pinch to zoom the picture, 1× to 6×, and move it; the zoom is of the picture only and is forgotten on leaving |
| Keys | every key goes to the sandbox while the picture has focus. On a Mac, ⌘ is sent as Ctrl, so ⌘C, ⌘V, ⌘A, ⌘T do there what they do at home | tapping a recognised text field in maximised Chrome asks the phone to open its keyboard. Use the keyboard button for other apps, smaller windows or embedded forms the viewer can’t identify |
| Clipboard | the browser can synchronise copied text and pass a paste to the sandbox | tap Paste to insert text directly, without copying it onto the sandbox clipboard. If the browser denies access, hold in the box that appears and choose Paste |
| Sound | none | none |

**Shortcuts while the Desktop has focus.** None of the page's. While the focused element is inside the Desktop's screen the page's key handler stands down entirely: ⌘K / Ctrl+K does not open the palette, `E` does not archive, `P` does not pin, Escape goes to the sandbox. To return keyboard focus to the page, click outside the desktop canvas (for example in the message box or list).

On a narrow page the swipe from the left that goes back does not start on the Desktop's screen, so that dragging there scrolls the sandbox instead; it works from the bar. The same swipe cannot start inside a portal's frame either, because touches inside a frame do not reach the outer page.

**Terminal.** “Terminal”, beside Desktop, opens a shell in the agent’s sandbox at `/a/<agent>/terminal`, in `/workspace` and with the agent’s environment secrets. It is the shell of `cloud-agents shell <id>`: one per agent, which goes on for 15 minutes after its last viewer leaves and shows what it said meanwhile. Opening it wakes the sandbox. On a phone, press the terminal or the keyboard button to type; the row of keys above the keyboard has what a phone lacks, and Ctrl holds for the next letter. Dragging scrolls back, or turns the wheel in a full-screen program. One device shows it at a time: the other says “It was opened somewhere else.” and offers **Use it here**. After `exit` it offers **Start another**. The page’s shortcuts stand down while it has the focus. A runner’s agent and an archived one have none, and a shared conversation doesn’t open its owner’s. The text is drawn with Ghostty’s terminal (`web/terminal/`).

**Portal, using it.** It is the app. Inside the frame the app may run scripts, submit forms, open dialogs, download files, open pop-ups (which leave the frame), write to the clipboard and go full screen; it may not navigate the page around it. Links inside stay inside. The header's three controls:

- **Reload** asks for a fresh entrance address and rebuilds the frame at the portal's start path. It is the way to restart a server that died and to get past an expired sign-in. Whatever state the app had in the frame is lost. Disabled while the request is in flight.
- **Copy address** copies the portal's public address (`https://<agent id>-<port>.<domain><path>`), which works only in a browser signed in to the page as the owner.
- **Open in a new tab** opens `/portal/<agent id>/<port>` on the page's own site, which signs the browser in to the portal and lands on it full-size, outside the page.

The app itself can navigate or ask for access to the clipboard. Reloading the frame can lose unsaved app state. A command saved with the portal runs again when the sleeping machine is woken. If nothing is listening, the app can show “Starting …” and refresh while the command comes up. A failed start can show the last output and suggest Reload. A background request can return “The app isn’t running” without starting the whole machine.

### When it ends

Closing the view leaves the portal registered. Closing the portal, stopping its agent as a whole or archiving it ends the registration. Existing content can remain in a tab until it next asks the server. Hiding the Desktop drops its live link; reopening reconnects. Neither leaving the panel nor losing the picture undoes clicks already sent to the machine.

Source: `web/chat.tsx`, `web/panel.tsx`, `web/desktop.tsx`, `web/terminal/`, `src/terminal.ts`, `web/portal.tsx`, `web/hooks.ts` (`showInstead`), `clients/pi-roam/shared/desktop-session.ts`, `src/portals.ts`, `src/portal-server.ts`, `src/portal-tool.ts`, `src/index.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | A narrow screen trades the conversation for the viewer. | Resizing can reveal the chat beside it; touch does not offer all remote inputs. |
| State | An eligible agent need not be generating text. | A new answer or a quiet agent does not close the panel. Archive changes availability. |
| Access | Owner only, including for a copied link. | The app’s own sign-in is separate from signing into this service. |
| Kind | Cloudflare cloud sandbox provides Desktop, Chrome profiles and portals. Runners, E2B and Sailbox do not. | Replacing the sandbox can restart the app without restoring its unsaved process state. |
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

## Interactions and edge cases

- The machine can be running without the agent working and vice versa.
- A loading state does not measure machine cost.
- Only the chat gives a durable account of the work, and it need not contain an action the owner performed manually on the desktop.
- Chrome profiles saved in Settings can be attached or changed from the Desktop header, restoring cookies and site data for Cloudflare sandboxes only.
