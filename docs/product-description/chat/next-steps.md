# Next steps

## Summary

When the open agent is at rest, a row of pill buttons can show between the conversation and the message box. It holds, left to right: up to three *suggested replies* written by the *judge*; "Archive"; a thin rule; "Ship"; "Review"; and, on a narrow page only, "Next *name* ›". Each has its own condition, and the row is absent when none holds.

The buttons look alike and behave in five different ways:

| Button | Shows when | A press |
| --- | --- | --- |
| A reply that is exactly "Yes" or "No" (with a send arrow) | the judge wrote it for the answer now at the end of the chat | sends that word at once |
| Any other reply (no arrow) | the same | puts the text in the message box and focuses it; nothing is sent |
| "Archive" | every branch the family committed to is *over* | archives the family at once and opens the next agent with news |
| "Ship" (no arrow) → "Press again to ship" (arrow, filled) | the agent changed files in a repository, and is not watching a pull request | first press arms it for 5 seconds; second press sends a fixed message |
| "Review" (arrow) | the agent changed files in a repository | sends a fixed message at once |
| "Next *name* ›" (narrow only) | this agent does not need you, no replies are offered, and another agent has news | opens that agent |

The whole row is for the owner only, hides while the agent is busy, hides while anything is typed in the message box, and hides the instant one of its sending buttons is pressed.

## The simple case

"overnight-devloop" ends a run with "Shall I merge pull request 12?". Above the message box the owner sees ([picture](../pictures/approvals/wide-next-steps-replies-ship-review.png)):

"Merge PR #12" · "Show me the skipped tests" · "Hold, not yet" | "Ship" · "↑ Review"

The owner presses "Show me the skipped tests". The words appear in the message box with the cursor after them, and the row disappears because the box is no longer empty. The owner presses Enter; the message is sent like any typed message.

When the agent ends that run with "I looked into it. Shall I go on?", the row comes back as "↑ Yes" · "↑ No" | "Ship" · "↑ Review". The owner presses "Yes". The row disappears at once, "Yes" appears in the conversation as the owner's message, and the agent works.

Seen in the preview at 1440×900.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> hidden
    hidden --> lands_only : at rest, the chat's link is live, Changes lists a file in a repository (Ship, Review)
    hidden --> offered : also the list's said-through equals the chat's newest entry, the end was in view, and the judge wrote replies
    lands_only --> offered : the judge returns and a list read brings the replies (they are put in front, moving Ship and Review right)
    offered --> hidden : something is typed in the message box (CSS only; nothing is forgotten)
    hidden --> offered : the box is emptied
    offered --> in_box : press a reply that is not "Yes"/"No" (text put in the box, focus moves there)
    in_box --> hidden : the box is not empty
    offered --> armed : press "Ship" ("Press again to ship")
    armed --> offered : 5 s pass, or a press on it is not made
    armed --> sending : press again
    offered --> sending : press "Yes", "No" or "Review"
    sending --> answered : the Worker accepts (row stays hidden for this entry)
    sending --> offered : the request fails (row back, with a notice above it)
    answered --> hidden : the agent is busy
    hidden --> offered : the next run ends on a new entry
    offered --> gone : press "Archive" or "Next" (the page opens another agent)
```

### Starting

The owner does nothing to start it; the row appears by itself. Three independent sources feed it, each with its own delay after a run ends:

1. **Ship and Review** need the chat's live link to say "not busy" (immediate) and the Changes read that the page makes each time the agent goes between busy and at rest (one request). They do not wait for the judge.
2. **Archive** needs the list's *landings* for the family to be all *over* (the list, read every 5 s).
3. **Replies** need all of: the chat *settled* (link live, not busy, nothing queued); the end of the conversation in view once, in a visible page, not while jumping to a linked message; the list's *said through* for this agent equal to the chat's newest entry; and the judge's verdict in that list row. The run's end reaches the list within one read (the chat asks for one as soon as the end is seen); the judge takes from a second or two up to a minute (its request is given 60 s, with 2 retries on a transport failure); its verdict reaches the page at the following 5-second list read.

So the usual order on screen is: the answer; "Ship" and "Review"; then, seconds later, the replies, inserted in front of them. Where "Ship" stood, "Yes" now stands; where "Review" stood, "No" (measured in the preview at 1440×900: "Ship" 506–564 px and "Review" 572–665 px before; "Yes" 506–575 px, "No" 583–648 px, "Ship" 665–723 px, "Review" 731–825 px after).

If the owner had scrolled up when the run ended, the replies do not appear until the end has been scrolled into view; "Ship" and "Review" do. Seen: scrolled to the top of a long chat, a new question came; the row showed "Ship" · "Review" for as long as the chat stayed scrolled, while the list's row for the same agent showed "Yes" and "No"; scrolling to the end brought "Yes" · "No" in front.

What the judge may write: up to 3 replies, "in the owner's voice, each at most 6 words. For a yes/no question exactly ["Yes", "No"]. For a choice, the options. [] if nothing is likely." The Worker keeps those of at most 60 characters with no hidden characters and drops the rest. When the judge could not run (*unsure*) there are none.

### Ending at once

- A reply other than "Yes"/"No" only changes the message box: its text is inserted with a space, the box takes focus, and the row hides. Deleting the text brings the row back. Nothing is recorded.
- "Ship", first press: the button turns to the accent colour and reads "↑ Press again to ship" for 5 seconds, then returns to "Ship" by itself. Pressing anything else does not disarm it. The label is three times as wide (58 px → 174 px), so on a wide page, where the row wraps, "Review" drops to a second line and the conversation moves up by a row's height, and back when the 5 seconds end ([picture](../pictures/approvals/wide-ship-armed-wraps-review-to-second-line.png)); on a narrow page, where the row scrolls sideways, "Review" slides right and back.
- "Next *name* ›" opens that agent, replacing this chat in the history so the back button still goes to the list.

### Becoming a run

"Yes", "No", "Review" and the second press on "Ship" send a message that *queues* (it cannot steer, and is offered only at rest, so it starts a run). At the press: the row disappears for this entry ("answered"), the page scrolls to the end, and the message shows greyed with "Sending…" until the Worker accepts it. It cannot be taken back.

The exact messages, which appear in the conversation as the owner's own bubbles:

- Ship: "Ship this. If the repository has a file .agents/ship.md, do what it says. Otherwise open a pull request and watch its checks."
- Review: "Review all your changes as someone who sees them for the first time. Look for mistakes, missing tests and anything that isn't needed. Fix what you find and tell me what you fixed."
- A reply: the word, "Yes" or "No".

"Archive" sends no message: it archives the family, reads the list, and opens the first other agent with news (needs-you ones first, then the most recently active), or the list if there is none. No confirmation, unlike the archive button in the title bar, which must be pressed twice.

While any of these requests is in flight every button in the row except "Next" is disabled.

### While the agent works

The row is absent. The open turn, "Working…" and Stop are as for any run ([sending](sending.md)).

### When it ends

A new run ends on a new entry, so "answered" no longer applies and the row is built again from the three sources above. If the request failed instead, the row returns at once with a red notice above it ("Can't reach the server."; [picture](../pictures/approvals/narrow-reply-failed-notice.png)); pressing the same button again reuses the same message key, so a message that did arrive is not delivered twice.

Source: `web/next-steps.tsx` (`NextSteps`, `AT_ONCE`, `SHIP`, `REVIEW`, `SURE_MS`), `web/settled.ts` (`settledEntry`, `repliesAt`), `web/chat.tsx` (the props given to `NextSteps`, `post`, `news`, `isLanded`), `web/hooks.ts` (`useEndSeen`, `useSeen`, `useAction`), `web/changes.tsx` (`useChanges`, `changedLines`), `web/news.ts`, `web/page.css` (`.next`, `.steps`, `.step`), `src/outcome.ts` (`JUDGE`, `parseVerdict`), `src/agent.ts` (`#judgeRun`, `JUDGE_MS`), `test/settled.test.ts`, `test/outcome.test.ts`.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Device | Narrow: one line that scrolls sideways, fading at the right edge; a button can be at most 78 % of the width; "Next *name* ›" is pushed to the far right and is cut off when the row is full ([picture](../pictures/approvals/narrow-next-steps-archive-ship-review-next-cut-off.png)). Wide: the row wraps onto more lines, no fade, no "Next". | Crossing 860 px re-lays the row and adds or removes "Next". The armed state of "Ship" is kept. |
| The agent's state | At rest only. Working, or waiting for an approval with the link live: no row. Failed: "Ship" and "Review" still show (seen in the preview under "The run ended…"); no replies. Stopped by the button: "Ship", "Review", no replies. Needs you with a question: replies; no "Next". Archived: no "Archive"; the rest as at rest. | Becoming busy removes the row at once; "answered" and the armed "Ship" are not carried to the next run's row except that an armed "Ship" stays armed for the rest of its 5 seconds if the row returns in that time. |
| Whose agent | Own only. A member, with read or prompt access, never has the row. | No effect. |
| Kind of agent | A child has the row like any agent; its replies exist whenever the judge wrote them, also for a run not *owed* to the owner. "Ship" and "Review" need a sandbox whose Changes list a file inside a repository; an agent on a runner has neither ("Changes" has nothing for a runner). "Archive" needs landings, so agents that never committed never get it. | No effect. |
| Keys held | None. Tab reaches the buttons after the conversation; Enter or Space presses. No shortcuts and no palette commands for Ship or Review. | No effect. |

## Cancel and interrupt

"Before it becomes a run": the row shows, a reply is in the box, "Ship" is armed, or a send is in flight.

| Event | Before it becomes a run | While the agent works |
| --- | --- | --- |
| Stop | Nothing to stop. There is no cancel for a press that sent; an armed "Ship" is cancelled only by waiting 5 s. | Stop ends the run; the message that the button sent stays in the conversation. The row returns with "Ship" and "Review"; replies do not (a stopped run has none). |
| Sending another message meanwhile | Typing hides the row. A message sent from the box starts a run and removes it. A reply already put in the box is ordinary text from then on. | No effect. |
| Going elsewhere in the page | Another agent: this chat is discarded with the row's armed and answered states; a reply that was put in the box stays as that agent's draft. A send in flight continues. | No effect. |
| The agent finishes, asks or fails meanwhile | The agent is at rest, so this is another device's or a wake's run ending: the chat's newest entry changes, the replies vanish until the list agrees with the new entry, and new ones may take their place under the pointer. | The row is rebuilt for the new entry. |
| An approval or another agent's question arrives | No effect on this row. On a narrow page "Next" may appear or change its name at a list read, if no replies are offered. | No effect. |
| The agent is woken by something else | The row disappears when the link says busy. A press in the gap sends "Yes" (or Ship, or Review) to a run that is about something else; the message queues behind it. | No effect. |
| Reload | Armed and answered are forgotten. The row is built again once the link, Changes and the list have been read. A reply that was put in the box comes back with the draft. | No effect. |
| The page is hidden or closed and shown again | Replies need the end to have been in view in a *visible* page; an answer that arrived while hidden gets its replies on return. The 5-second timer of an armed "Ship" keeps running while hidden. | No effect. |
| The network is lost | The chat is *cut off*, so it is not settled: replies disappear and "answered" cannot be recorded. "Ship", "Review" and "Archive" stay on screen for as long as the last state said "at rest", and a press on them fails with "Can't reach the server." above the row. | No effect. |
| The sign-in runs out | A press fails with the sign-in notice and the page reloads to sign in. Nothing is kept of the press. | No effect. |
| Second device or tab, or another member | "Answered" is per tab. Two tabs can each send "Yes" to the same question; both arrive, the second queues. After one tab sends, the other keeps its row until its link says busy (at once while live). | No effect. |
| The target changes underneath | Archived elsewhere: "Archive" goes at the next list read; replies, "Ship" and "Review" stay and still send, which restores the agent. A pull request watch ending brings "Ship" back. Renamed, moved: no effect. | No effect. |
| The window changes | The on-screen keyboard opening (focus in the box) does not hide the row; typing does. Wide to narrow adds "Next"; see Variants. | No effect. |

## Interactions with other systems

**Access and sharing.** Owner only (`isMine`). A member who may prompt types everything.

**What is kept, and where.** Replies are stored on the Worker with the run's outcome and come with the list. "Answered", the armed "Ship" and the key of a failed send are in the page's memory for this chat only and are lost on leaving it.

**Parents and children.** "Archive" archives the whole family and needs every member at rest. "Ship" and "Review" speak to the open agent only. "Next" can name a child (any agent in the list with news, not only heads).

**Archived agents.** No "Archive". The other buttons are offered and their messages restore the agent.

**Offline and reconnection.** See the table. A cut-off chat shows no replies but keeps "Ship" and "Review".

**Other devices and members.** Replies are the same on every device of the owner once each has read the list.

**Notifications and unread.** Replies need the end of the conversation to have been in view, which is also what marks the agent as read: the page shows replies and tells the Worker "seen" in the same step. Pressing a button does nothing further to unread.

**Slack, the command line and Pi.** Slack and the CLI have no suggested replies, Ship or Review; the owner types. The list's "Yes"/"No" under a row are the same replies filtered to those two words ([answers from the list](../list/answers-from-the-list.md)). Pi: see [interfaces/pi-plugin.md](../interfaces/pi-plugin.md).

**Phone and desktop.** One scrolling line with "Next" against wrapped lines without it. "Next" exists only on narrow because on wide the list is beside the chat. "Archive" jumps to the next agent with news on both.

**Keyboard and assistive technology.** The row is a group named "Next steps". "Ship" changing to "Press again to ship" is a change of the button's text and nothing announces it. A reply button and a sending button differ for a screen reader only by their words; the arrow icon has no text. Buttons in the row are 36 px high with a press area 8 px taller, also with touch (the approval card's buttons grow to 44 px with touch; these do not).

## Edge cases

- **"Ship" is offered whenever there are changed files in a repository and no pull-request watch**, whatever the landings say. In the preview it shows beside "Archive" on "Dark mode for the charts" ("PR 38 released · Merged, checks green") and on "overnight-devloop" ("PR 12 open", asking whether to merge). Whether the real Changes are empty after a merge was not checked.
- **"Ship" hides on a watch, not on a pull request.** `shipping` is "some watch's address contains `/pull/`". An open pull request the agent is not watching still gets "Ship"; a watch on someone else's pull request hides it.
- **"Review" answers a question.** With a question pending, "Review" (or "Ship") is sent as the reply to it.
- **A reply longer than the row**: at most 78 % of the width (420 px at most), then cut with "…"; the full text still goes into the box.
- **Two replies with the same text** would share a React key; the judge is not told to avoid it.
- **"Archive" then "Yes".** After "Archive" the page opens the next agent with news, whose row may start with "Yes" where "Archive" was (both are the first button). The buttons are disabled while the archive request runs, not after the jump. Seen: "Archive" on "Dark mode for the charts" opened "overnight-devloop" with "Yes" · "No" · "Ship" · "Review".
- **"Archive" with no other news** replaces the chat's address with `/` instead of going back, unlike "Archive" in the menu, which goes back to the list when the chat was opened from it. Read only.
- **Cut off with "Ship" showing.** With the link down the page cannot record "answered" (there is no settled entry), so after a successful "Review" the row could offer "Review" again. Read only.
- **A reply while a file chip is in the box**: not checked whether a box holding only a chip counts as empty.

## Open questions and verification

Seen in the preview (`node scripts/preview-page.mjs`, invented agents) at 1440×900: the row for a three-reply question, a reply going into the box and the row hiding, sending it, "Yes"/"No" returning, "Ship" arming and wrapping "Review", its return after 5 s, "Review" and its message in the conversation, the row absent while working, replies withheld while scrolled away and arriving in front of "Ship" on scrolling to the end, and which agents get which buttons ("merged", "typo", "footer": Archive · Ship · Review; "pull" with a pull-request watch: Review only; "failed": Ship · Review; "trip", "daily", "notes", "works", "approval": nothing). At 390×844: the scrolling row with "Next overnight-devloop" cut off, "Archive" jumping to the next agent, a failed "Yes" (offline) with its notice.

Not seen: the real judge's delay (the offline Worker's stand-in model cannot write a verdict, so every run there is *unsure* with no replies; the preview sets replies at the same instant as the answer). The order "Ship and Review first, replies seconds later" is therefore read from the code and reproduced only by scrolling. Pi. A member's view.

Looks wrong (each is in [raw/approvals.md](../raw/approvals.md)):

- Buttons that look the same send at once, send on the second press, edit, archive or navigate.
- Replies arrive seconds after "Ship" and "Review" and take their places: "Yes" lands where "Ship" was, "No" where "Review" was.
- "Archive" is one press here and two in the title bar, and it leaves the owner on another agent with a sending button where "Archive" was.
- "Review" sends a long instruction with one press and no undo; "Ship" needs two.
- Replies need the end in view; "Ship" and "Review" do not; the list shows "Yes"/"No" for a question whose chat shows none.
- "Ship" is offered on released work and on an agent that is asking whether to merge.
- The armed "Ship" moves "Review" and the conversation, twice.
- "Next" is cut off on a phone exactly when the row is full.
- The whole row vanishes when a character is typed, with no way to see the suggestions again but emptying the box.

`web/next-steps.tsx` and `web/settled.ts` are unchanged on `main` as of this writing; `web/chat.tsx` changed there (commit `1beb197`).

Verified against tmustier/cloud-agents commit `503c472`
