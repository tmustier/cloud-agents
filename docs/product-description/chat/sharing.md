# Sharing an agent

## Public link

“Share…” in More, or “Share” in the phone’s sheet, opens “Share” for the owner of any thread, archived ones too: a sheet on a phone, which a swipe down or a tap beside it closes, and a dialog elsewhere, which a click beside it closes.

- **“Share public link”** opens the share sheet on a touch device; elsewhere it is **“Copy public link”**. The first press creates the link: an address at which anyone can read a copy of the thread as it is then, without signing in. The copy has what people and the agent said to each other, the pictures, recordings, pages, maps and files they sent, and the questions with their answers. Thinking, commands, tool results, pictures that tools returned, messages between agents, news from GitHub or schedules, errors and withdrawn messages are left out.
- **“View shared page”** opens the copy as a reader sees it.
- **“Add new messages”** is there once the thread has gone on. It replaces the copy at the same address.
- **“Turn off public link”** asks again, then the address answers “This thread isn’t shared”. A new link has another address.
- **“Copy private link”** copies the thread’s own address, which needs a sign-in.
- **“Workspace”** opens the choice described below. It is there when there are other active members or the agent is already shared with them.

Settings → Shared links lists every thread with a public link. Pressing one opens the same sheet, with “Open thread”.

The copy is kept in R2 (`shared-chats/<token>`) beside a record of the link (`shared-links/<owner>/<agent>`). Files and pictures are read from where they are and only those the copy names are given out, so deleting a file or removing a picture from a chat takes it out of the shared page too. Disabling a member ends their links. Search engines are asked not to list the page, and links in it don’t say where a reader came from.

With a portals domain the address is `https://shared.<portals domain>/<token>`; without one it is `/s/<token>` on the Worker’s own address, as Cloudflare Access can guard the page’s domain.

Source: `src/shared-chat.ts`, `src/shared-links.ts`, `src/shared-page.ts`, `src/shared-markdown.ts`, `web/share-chat.tsx`, `web/settings-links.tsx`.

## Summary

Sharing an agent itself is with the workspace, not a named person. “Private” is the owner alone. “Workspace can read” opens the conversation, attachments and changes. “Workspace can prompt” also lets a member write and stop a run. It does **not** transfer the agent: its tools, sign-ins and bill still belong to the owner.

Source: `src/sharing.ts`, `web/sharing.tsx`, `web/workspace.ts`.

## The simple case

Open More → “Share…” → “Workspace”. “Workspace access” starts on the saved choice. Select “Workspace can prompt”. The dialog says “Everyone in the workspace can ask shared agents to read your other agents and run commands with your sign-ins, connections and secrets, at your cost.” Press “Let the workspace prompt”. A member now sees the agent in “Shared with you” and can send a message. “Workspace” in “Share” now says “Workspace can prompt”.

Source: `web/chat.tsx`, `web/sharing.tsx`, `web/workspace.ts`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    Private --> Read: save read
    Read --> Prompt: allow prompts
    Private --> Prompt: allow prompts
    Prompt --> Read: save read
    Read --> Private: save private
    Prompt --> Private: save private
```

### Starting

“Share” offers “Workspace” when there are other active members or the agent already has a sharing value, and says the current choice beside it. The workspace directory is cached: an old tab may need a fresh read before it offers the first share.

### Ending at once

The current choice cannot be saved again. “Cancel” or Escape closes without changing access. Downgrading to read or private uses “Save”, without the prompt warning. An unknown agent row grants no composer, owner-only actions or line comments while the list is loading.

### Becoming a run

The dialog closes on submit. The Worker changes this agent and all agents below it, not its parent, and publishes the updated sharing only after accepting the edit. Making a share does not itself start work. A member’s **message** does. The member cannot claim someone else as author. A file attached to the message is available through that agent, not through the member’s personal files URL.

### While the agent works

Owner and member watch one conversation. On a shared [approval](approvals.md), the owner can follow each participating writer’s name to their prompt. Readers can open a finished step for its decision and time. A message sent now can steer the run or wait. Stop in the message box ends that run for everyone. Unconsumed human messages, including another writer’s, are withdrawn. They remain in the transcript with author and attachments. They do not reappear in a different person’s editor or replay on the next run. A member waiting on a gated call sees who must decide; a message sent meanwhile says “Queued until the owner decides”. This is different from stopping a whole family. A member cannot decide an owner approval or use the owner’s model controls.

### When it ends

The owner gets ordinary attention and notification handling. A prompting member can read the answer in the chat; their shared row can change its line and time but does not acquire the owner’s unread mark or suggested replies. There is no member-specific answer subscription.

Source: `src/index.ts`, `src/sharing.ts`, `src/agent.ts`, `web/chat.tsx`.

## What a member sees of someone else’s agent

| Surface | Read | Prompt |
| --- | --- | --- |
| Conversation | Read-only note naming the owner and, when known, model; no quote-to-composer or editable live answer | Message box for the owner’s agent. On wide screens its placeholder mentions the owner’s sign-ins and budget, and the footer names the model. |
| More | Context and cost breakdown, no owner settings | Same; the phone sheet explains whose sign-ins and money pay for the work. |
| Project | The agent’s repository can appear, but the owner’s project name and ID are absent from the shared row, phone sheet and search. | Same, even for another admin. |
| Files | Expand files, select and copy code | Also add a comment to the member’s message. |
| List | Owner’s name and a shared row, not the owner’s approval buttons | Same, even when this member prompted. |

Source: `web/agent-list.tsx`, `web/chat.tsx`, `web/sharing.tsx`, `web/diff.tsx`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | A sheet on a phone, a dialog elsewhere. A member sees cost responsibility in the phone sheet or desktop placeholder. | The message box moves with the layout. |
| The agent's state | Sharing can be changed in any state: working, at rest, needing the owner, stopped, archived. A member with a promptable row can write: a message to a stopped or failed agent starts a run. | A run ending changes nothing about access. |
| Whose agent | Own: the menu item and the dialog. Shared to read or to prompt: no item; the table above. | The owner changing prompt to read while a member is typing: the member's page learns at its next list read and swaps the box for the read-only sentence; a message sent in the gap is refused with "its owner shared this agent to read only" and written back into the box. |
| Kind of agent | Sharing a parent shares everything below it. Sharing a child shares it and what is below it, not its parent: members then see the child as a row of its own with no parent. A later change on the parent overwrites the children's. A runner agent is shared the same way; a prompt reaches the owner's own machine. A project decides the start; moving an agent re-shares its whole family as a new agent in the destination would be, overwriting a choice made in this dialog. | A child started while the parent is shared is shared the same way from its first moment. |
| Keys held | The choice is a form: arrow keys move between the radios, Enter presses the button, Escape cancels. No shortcut opens it; the palette lists “Share…”. | No effect. |

## Cancel and interrupt

"Before it becomes a run" covers both the owner with the dialog open and a member with text in the box. "While the agent works" is a member's prompt being worked on.

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | Cancel abandons an unsaved choice. | Stopping the run records all unconsumed human messages as withdrawals. |
| Sending another message meanwhile | The dialog is modal; nothing can be sent from this chat while it is open. | A second message from the member, or one from the owner, steers the same run. Each shows with its author's name on the other's screen. The model reads them in arrival order. |
| Going elsewhere in the page | The dialog belongs to the chat: leaving closes it without saving. A member's unsent text is kept as their own draft for this agent. | The member can leave; they will not be told when it ends. |
| The agent finishes, asks or fails meanwhile | No effect on the dialog. | Owner: unread, needs you, alert. Member: the row's line changes. |
| An approval or another agent's question arrives | No effect on sharing. | Only the owner decides or answers. |
| The agent is woken by something else | No effect. | A schedule, a watch or the owner can start a run on a shared agent at any time; the member's text, if sent then, steers that run instead of starting its own. |
| Reload | The dialog and its unsaved choice are gone. A member's draft comes back. | No effect on the run. |
| The page is hidden or closed and shown again | The dialog stays as it was. | The member's list and chat catch up; nothing marks what is new. |
| The network is lost | "Save" fails after the request times out, with the dialog already closed and a notice in the conversation. A member's send fails and returns to the box ([chat/sending.md](sending.md)). | The member's chat shows its last state. |
| The sign-in runs out | The request fails with "You're signed out." and the page reloads to sign in; the choice is lost. | The same as for any chat. |
| Second device or tab, or another member | Another tab of the owner's shows the new label at its next list read. Two tabs choosing differently: the last request wins. An open dialog does not notice that the sharing changed underneath; its "current" choice and its warning are then about a state that is gone. | Several members can prompt one agent at once; there is no sign of who else is there or typing. |
| The target changes underneath | If made private the row disappears on refresh. | The Worker checks access for subsequent calls. An archived share is not in the member’s list. |
| The window changes | No effect. | No effect. |

## Interactions with other systems

**Access and sharing.** This document. The page signs a person in by email through Cloudflare Access; who that is, and whether they are an admin, is in [global/settings.md](../global/settings.md). Admins do not see members' private agents. Each owner's families remain separate across moves, restarts and session changes.

**What is kept, and where.** The Worker stores access on the agent. Member drafts belong to the member. Files submitted for a shared agent belong to the owner. The page may cache rows and names.

**Parents and children.** Above. In the member's list a shared family folds as it does for its owner ("1 agent"), without the "for you" count.

**Archived agents.** Archived shares leave the member’s list. The address may remain readable. Without a list row the page has no prompt controls.

**Offline and reconnection.** Nothing special. A member's list keeps showing a shared agent it can no longer reach until a list read succeeds.

**Other devices and members.** Above.

**Notifications and unread.** All of it is the owner's. A member's list row for a shared agent is stripped of unread, needs you, replies, pin, when it was last seen or asked, and portals, and reports zero waiting approvals. The page never marks someone else's agent as seen. Members cannot subscribe to an agent.

**Slack, the command line and Pi.** Slack reaches a person's own agents only. The CLI has `cloud-agents share <id> private|view|prompt` (answers "view: 2 agents"), `ls --shared` (others' rows, and " shared to view" on one's own), `workspace` and `workspace sharing <how>`. The Pi plugin does not ask for shared agents. An agent's own tools (`agents_list`, `agent_send`, transcripts) see its owner's agents only, whoever prompted it.

**Phone and desktop.** Same sharing choices; the narrow sheet and wide composer differ as described above.

**Keyboard and assistive technology.** The dialog is named "Workspace access" and its radio group the same. The warning is an alert. The read-only sentence is a note. A member's bubble and the owner's differ for a screen reader only by the name read before the text.

## Edge cases

- A child inherits its parent’s access. At the top level an explicit choice wins over a project default and then the workspace default.
- A later project move can replace a share chosen by hand.
- Losing a list row hides the composer, but cannot recall text someone already saw.
- An owner ID can appear until the directory supplies a display name. One writer’s messages may have no visible name in a single-author conversation.
