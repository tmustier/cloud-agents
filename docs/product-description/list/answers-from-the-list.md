# From a list question to its answer

## Summary

A question or approval on a list row is a preview and link, not an inline input. The owner answers in chat, or directly on a card in [Focus](places.md).

## The simple case

In the list, “Rain alerts” shows “Open a pull request for the rain alerts?” under its name. Pressing the row opens the conversation (or pressing “Focus” beside “Needs you” opens the card in Focus). Only there do “Open it” (marked “agent pick”), “Skip” and the other options appear. Pressing the row itself does not approve or answer anything.

## The interaction, event by event

### Starting

A row shows the first waiting approval’s title (or “Approved/Declined · …” while held in its undo window) or the first explicit question, with a count when several are open. When a child is the one asking, the head’s row prefixes the line with the child’s name. Pressing the family row still opens the head; expand its child count to go straight to the asking child, or open Focus to answer the child’s card directly.

### Ending at once

Folding a section or scrolling past a row does not answer it. Reading an inferred question (“said” without explicit options) clears it from Needs you. Explicit questions, approvals and action cards stay open until answered, decided, skipped, replaced or withdrawn.

### Becoming a run

Both chat and Focus render the same interactive cards, owned only by the account owner:

- **Choice questions.** A lone choice question submits in one press. With multiple choice questions, the owner can pick across them, press “Use the agent’s picks” to fill recommended options, write “Something else…”, and submit together (“Send N of M” or “Send all”, leaving unanswered ones open) or “Skip all”. In-progress picks and typed text are saved on the device per agent so they survive reload and tab switches.
- **Visual and paged questions.** When any open question has attached visuals (a picture, before-and-after, or live page), questions step one at a time (“1 of N”) with “Your answers so far” rows to jump back and change an earlier answer. Questions whose options each have their own visual let the owner switch between them, press “Choose this”, or press the pen button to add words (“\<Option\>, but…”).
- **Secret, sign-in and fill cards.** Rendered individually above choice questions, each with a Skip button:
  - **Secret (`SecretCard`)**: prefilled secret form (with a link to the provider page where supplied); saves the secret directly to the Worker’s store and sends only the secret’s name as the answer.
  - **Sign-in (`ConnectCard`)**: one-button OAuth flow (“Sign in to \<service\>”); the question closes automatically once the service returns.
  - **Fill (`FillCard`)**: cropped screenshot of the page and its fields (text, password or one-time code). Hidden values (passwords and codes) go straight to a one-use, 15-minute Worker store for that site; the agent receives only the token names, never the values. Includes “Use the desktop instead”.
- **Approvals (`ApprovalCard`)**. Offers Approve / Send / Approve edits (with inline or full-screen email editing where supported), Decline, or “Or say what to change” (sent immediately; unsent change text is preserved if delivery fails).

### While the agent works

Choice answers and skips wait in a 5-second undo window; approval “yes” waits 10 seconds and “no” waits 5 seconds. In chat, a held card morphs into a countdown strip with Undo; in Focus, the card leaves immediately and an Undo toast appears. For secret, sign-in and fill cards, holding or sending a Skip hides the form rather than unmounting it, so undoing or a failed skip preserves everything already typed.

The list updates immediately from pending answers and held/sent approval decisions without waiting for the next poll: answering all open questions switches the row to Working; deciding all pending approvals clears Needs you (resting in Done while the last decision is still in its undo window, then moving to Working once sent).

### When it ends

Once accepted, the agent resumes with the answer or decision and moves to Working, Ready, Done, or another request. A pinned family stays under Pinned. A family can remain in Needs you if another descendant still has an open request.

```mermaid
stateDiagram-v2
    [*] --> Row
    Row --> Chat: open row
    Row --> Focus: open Focus
    Chat --> Held: answer, decide or skip
    Focus --> Held: answer, decide or skip
    Held --> Chat: undo
    Held --> Focus: undo
    Held --> Working: hold ends or dismissed
    Chat --> Working: save secret, fill or sign-in
    Focus --> Working: save secret, fill or sign-in
```

Source: `web/agent-list.tsx`, `web/focus-view.tsx`, `web/approvals.tsx`, `web/questions.tsx`, `web/ask-card.tsx`, `web/secret-card.tsx`, `web/connect-card.tsx`, `web/fill-card.tsx`, `web/replies-kept.ts`, `src/answered.ts`, `web/held.tsx`, `web/list-motion.ts`, `web/main.tsx`, `src/outcome.ts`.

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Phone or wide | On wide screens the chat or Focus sits beside the list. |
| The agent’s state | A question can coexist with work | Working does not turn a list row into an input. |
| Whose agent | Owner decides | Shared access hides owner-only question, secret, sign-in, fill and approval actions. |
| Kind of agent | Child or head | Expand the family for the child’s chat, or answer its card directly in Focus. |
| Keys held | `J` or `K` outside a field | Number keys act on offered choices in chat and Focus, not on list rows. |

## Cancel and interrupt

| | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | No run to stop by reading | Stopping is separate from answering. |
| Another message | Drafting does not answer | A sent reply can settle an inferred question. |
| Go elsewhere | The row is a link | Held submissions outlast the view they were pressed in. |
| Agent finishes, asks or fails | Preview can change | A fresh question replaces the old one; held taps and undo stay tied to the question IDs they started on. |
| Another approval or question | Separate row or card | The Needs you heading counts families, not individual questions. |
| Another wake | No action taken by the row | New work may update or withdraw the question. |
| Reload | Selection comes from the address | Unsent picks survive on the device; current questions come from the agent. |
| Hide and return | Hidden is not an answer | Hiding the page flushes held submissions. |
| Network loss | Cached previews can be old | Failed submissions restore the card and report an error. |
| Sign-in ends | Sign in to open the chat | Sign-in loss is not a decision. |
| Another device or member | Someone else may have acted | The next read removes already-settled requests. |
| Target changes | Rename changes the link label | Archived families leave the attention count. |
| Window or touch changes | A swipe is not an answer | The same conversation persists across widths. |

## Interactions with other systems

**Access and sharing.** Only the owner can decide approvals or submit answers, secrets, sign-ins and fill cards.

**What is kept, and where.** The agent holds explicit questions; row previews come from list data; unsent picks live in device storage until sent or closed; passwords/codes from FillCard live in a 15-minute one-use Worker store.

**Parents and children.** One family row may represent several independent questions across descendants; each gets its own card in Focus.

**Archived agents.** Restoring is separate from replying.

**Offline and reconnection.** Chat and list can update at different times; live pending answers bridge the gap until the next poll.

**Other devices and members.** A second tab or device can settle a question before the first acts; unsent picks merge per question ID across tabs.

**Notifications and unread.** A push is not an answer. A blue unread cloud alone is not a question.

**Slack, the command line and Pi.** A Slack or CLI decision removes the approval from the list on refresh.

**Phone and desktop.** Returning to the phone list takes the chat’s question card out of view; Focus lets the owner triage cards one by one without opening threads.

**Keyboard and assistive technology.** Tab reaches row links and expansion buttons; offered keyboard shortcuts work inside chat and Focus.

## Edge cases

A long question on a list row clips after two lines; opening the chat or Focus shows the full wording. If a question group changes while a choice or skip is held, the held press stays tied to the exact question IDs it started on rather than cancelling or overwriting new questions.
