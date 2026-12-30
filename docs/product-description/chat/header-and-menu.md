# The chat bar and More

## Summary

The bar on a phone floats over the conversation. Back is at the left, then the views of the agent: “Chat”, “Files” and “Desktop”, with the one that shows marked. A group at the right holds Archive or Restore, and More. The ring around More’s dots is what is left of the subscription. The views keep their place as one gives way to another, and none is in More. A wide chat has room to show its title, a parent link where applicable, and a short line below the title, with buttons for Pin/Unpin, Files and Desktop. There is no diff count.

## The simple case

Open a chat, then press the three dots. On a phone the sheet (`web/chat-sheet.tsx`) opens over the chat, in the look of the card on [New agent](../start/new-agent.md). Press the name to rename the agent. At the top is a **Pin** row (“Pin · Keep at the top”, or “Pinned · At the top of Threads · Unpin”) for active top-level agents. Below that, the first card has its project, sharing where there are others to share with, the model, and every thinking level and speed one press away. The second says how full the context is, with “Compact” beside it at rest; the cost, which opens “Tokens and cost”; and what is left of the subscription. A third has “Topics”, the agents it started and a Stop for the family, when there are any. Later and unread are also swipes on the agent’s row in the list; the Chrome profile is on the Desktop. On a wide screen a Pin/Unpin button sits directly in the chat header, and More is a menu anchored to the button. Pressing `P` on the keyboard also toggles pin/unpin.

## The interaction, event by event

### Starting

The address chooses the chat. The name and actions can arrive after the last conversation does. The back arrow’s dot means **other** agents have news, not that this chat has unread text. The accessible label can say “All agents, 4 with news”; this counts agents, not the number of families in one list section. A narrow chat’s heading is available to assistive technology without another line over the conversation.

### Ending at once

Opening and dismissing More does not change the agent. The wide menu’s current action labels keep their places while it is open. An action that has become unavailable is disabled rather than replaced under a finger. Reopen for the current choices. Pin and Unpin update optimistically in the header, phone sheet and list. A topic can put words into the box; this does not send them. Going from one view to another replaces the address, so Back leaves the agent. From a view that a link in the conversation opened, Back returns to the conversation. Once “Chat” has led there already, Back and a swipe leave the agent.

### Becoming a change

| Control, when available | Effect |
| --- | --- |
| Plan ring, figures or “Tokens and cost” | Inspect a subscription window, context, cache or usage. They are [different measurements](model-context-cost.md). |
| Pin / Unpin (header button on desktop, top row of phone sheet, More menu, `/pin`, or `P`) | Pins or unpins an active top-level chat at the top of Threads. |
| “Rename”, sharing, “Put in a project” or “Move to another project” | Open a separate form. Moving can affect parents and siblings too. See [projects](projects.md) and [sharing](sharing.md). |
| “Mark as unread” | At rest with an answer, resets reading and leaves the chat. If the owner has moved elsewhere, a late response does not move them back. |
| Later or “Hide until later…” | Postpone the whole head. “Show again” reverses it. Not a control on an individual child. |
| “Compact the conversation” | At rest, requests a shorter context. The old conversation remains readable. A short conversation can be refused immediately. A [later failure](model-context-cost.md) shows its reason in chat, including after reopening. |
| Stop | On a phone only while an agent below works. “Stop this agent”, “Stop it and its agent” or a count such as “Stop it and its 5 agents”. One press stops the family, including its active children and future work. No countdown. |
| Archive or Restore | Put away, or bring back, this conversation and descendants. See [Archive](archiving.md) for the sheet and Undo. |

### While the agent works

The square by the composer interrupts only this run. It does not wait on a menu operation and does not stop a child. A family Stop can be available because a child is working even when the square is absent. The menu does not freeze the run or future arrivals. A second conflicting action can say “Another action is still in progress.” A setup choice saves in order behind another choice and stays visible until the live stream catches up.

### When it ends

A family Stop reports the number stopped and what was ended, and any warning. A failed menu action has a notice visible even when the end of the chat is offscreen. The list and the open chat catch up separately. The square is gone as soon as the live conversation is no longer working. If nothing was running, a family Stop does not invent a stopped turn in an idle relative’s history.

Source: `web/chat.tsx` (`Chat`, `useMenuItems`, `usePin`, `Menu`, `Rename`), `web/chat-sheet.tsx`, `web/shortcuts.ts`, `web/archive.ts`, `web/hooks.ts`, `web/held.tsx`, `web/sending.ts`, `src/index.ts`, `src/agent.ts`.

## Variants

| | Before | During |
| --- | --- | --- |
| Device | A phone shows a sheet (with a top Pin row) and the views in the bar; a wide window shows a menu and header buttons for Pin, Files and Desktop. | Widening dismisses the phone sheet. Between 860 and 1199 px a panel replaces the chat but the list stays. |
| State | Busy hides Compact and Mark as unread. Archive remains available. | Archiving replaces Archive with Restore, removes Pin and suppresses an active Desktop. |
| Access | A member can inspect figures and Files, not the owner’s setup, Pin, Desktop or family controls. | A reader cannot insert a line comment. The Worker checks current access. |
| Kind | A runner has no cloud Desktop and no Files, so its bar shows no views. A child can link to a parent and has no Pin or Later. | A new descendant can change the scope of the next family action. |
| Keys | Palette commands and single-key shortcuts (`P` to pin/unpin, `E` to archive, `H` for Later, `U` for unread) follow available actions. | Escape dismisses an open layer; a text field owns its typing keys. |

## Cancel and interrupt

| Event | What changes |
| --- | --- |
| Stop, send, question or approval | Independent of opening More. A newly obsolete menu item cannot be pressed. The square and the menu do not have the same scope. |
| Back, list, palette or another panel | Leaving the chat dismisses local forms; a submitted request can finish after leaving. Panel Back targets the chat, not whichever panel was last open. |
| End, failure, another wake or another device | Label and availability follow the live report and list. A stale action can fail, not move to the next row by name. |
| Reload, hidden page, network or session loss | Menus are not drafts. An in-flight result may be unknown until the next successful read. A sign-in failure offers Sign in. |
| Rename, project change, parent Stop or archive | The chat address remains its ID. The next menu reflects the new state and ownership. |
| Resize or cancelled touch | A dismissed menu makes no request. Do not infer that a change already submitted was cancelled. |

## Interactions with other systems

The same controls are offered through the [palette](../global/palette-and-shortcuts.md) and slash commands in the composer ([composing.md](composing.md#slash-commands)). A phone can give a short haptic tick on supported actions and devices; a tick acknowledges contact, not successful delivery. The browser’s back history, active list selection and the Worker’s read record are distinct. See [sending and Stop](sending.md), [panels](portal-and-desktop.md) and [Changes](changes.md).

## Edge cases

- **Pinned child:** Pinning applies to active top-level agents; a child chat does not offer Pin in the header or sheet.
- **Stale menu item:** While the desktop menu stays open, an item that becomes invalid disables in place rather than shifting other items under the cursor.
