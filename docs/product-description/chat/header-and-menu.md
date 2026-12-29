# The chat bar and More

## Summary

The bar on a phone floats over the conversation. Back is at the left. A group at the right can hold the plan ring, Archive or Restore, and More. **More** is where the phone shows the full name, current state, setup and actions. A wide chat has room to show its title, a parent link where applicable, and a short line below the title. There is no diff count.

## The simple case

Open a chat, then press the three dots. On a phone the [sheet](../pictures/current/phone-menu.png) opens over the chat. It has the name and project, then rows in three groups: “Model”, “Thinking” and “Topics”; “Pin”, “Later” and, while something runs, Stop; and “More”. “Topics” opens the list of what the conversation is about, each with its note; press one to write about it. “More” has “Speed” where there is a choice, “Changed files”, “Desktop”, “Rename”, sharing, project, “Chrome profile”, “Mark as unread”, “Tokens and cost” and “Compact the conversation”. The state is not repeated here, as the chat says it, nor are Archive and what is left of the subscription, which the bar has. A project named after its repository is not followed by the repository. Steps that edited files end with “Changed files” when opened, and steps that worked in Chrome or the desktop with “Desktop”. Press “Changed files” to see them. Back goes to this conversation. On a wide screen More is a menu anchored to the button; “Show changed files” is in it. The Desktop button alongside it toggles the desktop.

## The interaction, event by event

### Starting

The address chooses the chat. The name and actions can arrive after the last conversation does. The back arrow’s dot means **other** agents have news, not that this chat has unread text. The accessible label can say “All agents, 4 with news”; this counts agents, not the number of families in one list section. A narrow chat’s heading is available to assistive technology without another line over the conversation.

### Ending at once

Opening and dismissing More does not change the agent. The menu’s current action labels keep their places while it is open. An action that has become unavailable is disabled rather than replaced under a finger. Reopen for the current choices. Pin and Unpin change a list position and menu label. A topic can put words into the box; this does not send them.

### Becoming a change

| Control, when available | Effect |
| --- | --- |
| Plan ring, figures or “Tokens and cost” | Inspect a subscription window, context, cache or usage. They are [different measurements](model-context-cost.md). |
| “Rename”, sharing, “Put in a project” or “Move to another project” | Open a separate form. Moving can affect parents and siblings too. See [projects](projects.md) and [sharing](sharing.md). |
| “Mark as unread” | At rest with an answer, resets reading and leaves the chat. If the owner has moved elsewhere, a late response does not move them back. |
| Later or “Hide until later…” | Postpone the whole head. “Show again” reverses it. Not a control on an individual child. |
| “Compact the conversation” | At rest, requests a shorter context. The old conversation remains readable. A short conversation can be refused immediately. A [later failure](model-context-cost.md) shows its reason in chat, including after reopening. |
| Stop | “Stop this agent”, “Stop it and its agent” or a count such as “Stop it and its 5 agents”. One press stops the family, including its active children and future work. No countdown. |
| Archive or Restore | Put away, or bring back, this conversation and descendants. See [Archive](archiving.md) for the sheet and Undo. |

### While the agent works

The square by the composer interrupts only this run. It does not wait on a menu operation and does not stop a child. A family Stop can be available because a child is working even when the square is absent. The menu does not freeze the run or future arrivals. A second conflicting action can say “Another action is still in progress.” A setup choice can be saved in order behind another choice.

### When it ends

A family Stop reports the number stopped and what was ended, and any warning. A failed menu action has a notice visible even when the end of the chat is offscreen. The list and the open chat catch up separately. The square is gone as soon as the live conversation is no longer working. If nothing was running, a family Stop does not invent a stopped turn in an idle relative’s history.

Source: `web/chat.tsx` (`Chat`, `useMenuItems`, `Menu`, `Rename`), `web/archive.ts`, `web/hooks.ts`, `web/held.tsx`, `web/page.css`, `web/sending.ts`, `src/index.ts`, `src/agent.ts`.

## Variants

| | Before | During |
| --- | --- | --- |
| Device | A phone shows a sheet, a wide window a menu. | Widening dismisses the phone sheet. Between 860 and 1199 px a panel replaces the chat but the list stays. |
| State | Busy hides Compact and Mark as unread. Archive remains available. | Archiving replaces Archive with Restore, removes Pin and suppresses an active Desktop. |
| Access | A member can inspect figures and Changes, not the owner’s setup, Desktop or family controls. | A reader cannot insert a line comment. The Worker checks current access. |
| Kind | A runner has no cloud Desktop. A child can link to a parent. | A new descendant can change the scope of the next family action. |
| Keys | Palette commands follow available actions. | Escape dismisses an open layer; a text field owns its typing keys. |

## Cancel and interrupt

| Event | What changes |
| --- | --- |
| Stop, send, question or approval | Independent of opening More. A newly obsolete menu item cannot be pressed. The square and the menu do not have the same scope. |
| Back, list, palette or another panel | Leaving the chat dismisses local forms; a submitted request can finish after leaving. Panel Back targets the chat, not whichever panel was last open. |
| End, failure, another wake or another device | Label and availability follow the live report and list. A stale action can fail, not move to the next row by name. |
| Reload, hidden page, network or session loss | Menus are not drafts. An in-flight result may be unknown until the next successful read. A sign-in failure offers Sign in. |
| Rename, project change, parent Stop or archive | The chat address remains its id. The next menu reflects the new state and ownership. |
| Resize or cancelled touch | A dismissed menu makes no request. Do not infer that a change already submitted was cancelled. |

## Interactions with other systems

The same controls can be offered through the [palette](../global/palette-and-shortcuts.md). A phone can give a short haptic tick on supported actions and devices. A tick acknowledges contact, not successful delivery. The browser’s back history, active list selection and the Worker’s read record are distinct. See [sending and Stop](sending.md), [panels](portal-and-desktop.md) and [Changes](changes.md).

## Edge cases and verification

Compared narrow and wide menus, disabled controls, archived Desktop and family labels in Chrome; checked idle and busy Stop, read-only Changes, conflicting saves and the retained question in Worker and unit tests. Not verified on a physical iPhone, a screen reader or a real remote desktop. [Header verdicts](../verdicts/header.md).
