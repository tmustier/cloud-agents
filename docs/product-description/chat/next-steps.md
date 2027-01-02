# Questions, plans, topics and next steps

## Summary

An agent can put a specific decision to its owner with `ask_owner`. This makes a **question**, with a place to answer it in the chat (and in Focus), and a reason for it to stay in Needs you—even above a later failure so quiet sweeps spare the chat. An agent can also publish a live **plan** checklist (`plan`) while working, and maintain a **topics** strip (`where_it_stands`) when a conversation spans several ongoing threads. Finally, an agent can simply write a question in prose; the page may offer replies, and reading the answer clears that inference even if the owner does nothing else. Neither kind of question approves a waiting tool—see [Approvals](approvals.md).

| Where it came from | What you see | What one press does |
| --- | --- | --- |
| The agent’s `ask_owner`, one question | A card below the work, sometimes with a reason, and choices: each with “agent pick” beside the one recommended, what speaks for it, what speaks against it on a line of its own (`against`), and what it sets off, which is behind an arrow when the other two are there | One choice answers, with five seconds to undo. “Something else…” starts a written answer instead; in Focus the message box under a lone question does that. |
| One that takes several of its options (`multiple`) | “Choose all that apply.” and a tick box at each option, with “agent pick” at each that is recommended | An option is ticked or cleared. “Agent’s picks” ticks those recommended, and doesn’t send. “Something else…” adds words to what is ticked. Send answers, as in “→ Retries; Logs; also: name them”. With pictures, “Choose this” ticks the one in the middle. |
| One whose options have something to look at | The options side by side, each a picture or a page, with what the one in the middle means under it | Swipe or press to look at another. Press the middle one to see it over the whole screen. “Choose this” answers, with five seconds to undo. The pencil answers with that option and more words. |
| One with a picture for all of it | The picture above the choices, under the reason | The same as without one. |
| Several, of which one shows something | One after another in the same card: “Question 1 of 3”, with a way back | Each choice or Skip goes on to the next, which has the answers so far beside that line, each with “Change”. After the last they are sent together, and the skipped ones closed. |
| One that asks for a secret (`secret`) | A form with one empty field, for the value. A link leads to where it is made. What it is for, the hosts it is sent to and the repositories whose agents get it are in a sentence under it | Save stores it and answers “Saved as NAME”, retiring the card on acknowledgement. “Change” opens the rest of the form. Skip closes it, with five seconds to undo. |
| One that asks to fill in a page (`fill`) | A picture of the page and a field for each thing it wants: to write in, to choose one of several or to tick any number. Some are filled in by the agent to check. The site it is for is under them | “Fill it in” hands it over and answers, retiring the card on acknowledgement. “Use the desktop instead” opens the desktop. Skip closes it, with five seconds to undo. |
| One that asks to sign in (`connect`) | A card with one button (e.g. “Sign in to Google”) and the app it goes through | Leads to the service’s sign-in on any device; closes automatically once sign-in succeeds. |
| Several questions | One group. Each has its own choices or a text field | Select or clear a choice. “Use the agent’s picks” fills unanswered questions with recommendations, if any. It does **not** send. |
| The agent’s `plan` | One line above the message box while it works: the step in hand and “2 of 5” | A press opens all its steps over the chat. Read-only; it goes when the work stops. |
| The agent’s `where_it_stands` | A “Topics” strip at the top of the chat (from two topics on) | Opens a panel grouped by state with “Reply” buttons on active topics. |
| An answer that ends on a yes/no question | “Yes” and “No” after the answer | Sends at once. |
| Any other answer to the owner | Up to three messages they may want to send next, after the answer, written as they write | Goes into the message box to edit or send. The others stay, and each one pressed is added on a line of its own; pressed again, it is taken out. |
| Finished work on a tracked branch | Archive can appear after the answer, once the list has heard of it and it asks nothing | The same action as Archive in the header. See [Archiving](archiving.md). |

There are no reply buttons in the list. A list row can say what is being asked; open the chat or Focus to answer.

Source: `web/questions.tsx`, `web/ask-card.tsx`, `web/decision.tsx`, `web/shown.ts`, `web/next-steps.tsx`, `web/plan.tsx`, `web/topics.tsx`, `web/chat.tsx`, `web/settled.ts`, `src/outcome.ts`.

## The simple case

“Open a pull request for the rain alerts?” The agent recommends “Open it” and says what this would do. To say “Open it tomorrow”, press “Something else…” and type that. Typing the exact words of an option does not select it or clear what you were writing. Even the character after “Open it” matters. Press Send. The answer briefly replaces the card, with Undo. When it goes through, the message carries both the question and the words “→ Open it tomorrow”. The reply is not the opening of the pull request: the agent still has to do that.

## Deciding by looking

A question belongs to the answer that led to it. Once the agent has finished, the chat shows the first paragraph of that answer, the question right under it, then the rest of the answer. It opens at that paragraph, with what was asked above it where all of it fits, or at the question where the screen can't hold both. The pictures take the height that the words leave, between 150 and 420 pixels, so that on a phone the picture, its meaning and the button are seen together. The same card stands in Focus.

- **What an agent gives.** `shows` on a question or an option is a png, jpg, webp, gif or html file, by its path or by the ID of one it sent. Options can share one html page, which `pi.onShow` tells the option that is looked at. A page shared without that is refused, as is any other type; then nothing is asked. A file that a question shows is not repeated among the things the agent made.
- **An option without a picture** says so in its place.
- **None given.** A lone question then shows the last picture or page the agent sent since it was last woken, with its note. It is a guess at what the question is about.
- **Over the whole screen** a page can be used, a long picture scrolls, and a press changes between all of a picture and its full width. Swipes and arrows change the option. Pulling the bar at the bottom down, its button and Escape go back. What a page offers as an answer still goes to the message box.
- **The pencil** puts the option in the message box as a chip; what follows it is sent as “→ Drawer, but smaller”. In Focus, and among several questions, a text field opens in the card instead, under “Drawer, but…”. Words that name the option again are sent as written: “Drawer, but smaller” does not become “Drawer, but Drawer, but smaller”.
- **Until they are sent,** the answers and what is being written are kept on the device (`web/replies-kept.ts`): going back, opening the chat from Focus and a reload all show them as they were left, and editing, skipping or closing a question in one tab preserves answers kept for other tabs or agents.
- **Afterwards** the held answer and the answer in the chat have a small picture of what was chosen. It opens all that could be chosen. A question that was skipped leaves its pictures in the chat.

## Adding a secret

An agent that lacks a key asks for it with `secret` on a question: a name, how it is used, the hosts, and the page where the key is made. Its owner pastes the value; everything else is there and can be changed. The value goes to the secrets store by the same request as from Settings, not in the answer, so neither the agent nor its transcript has it. Once acknowledged, the card retires immediately without waiting on a list refresh (keeping progress and any refusal visible if it fails). If only the answer fails, Save sends just that again. The form starts with the repository the agent works in. A secret of that name that the agent has already is replaced where it is, and the form says from when that one is. Each secret has its own form, above any other questions. Slack shows the question with a link to the form, as a reply there would go to the agent.

An agent that makes a key itself, on a website open in its Chrome, has the platform take it off the page with `keep_secret`: it isn't in the chat, and nobody has to copy it. A new name goes to the secrets for the agent's repository. A name that is there already gets the new value and is used as before; an agent can't change where it is sent.

Source: `src/secret-ask.ts`, `web/secret-card.tsx`, `web/secret-form.tsx`, `src/keep-secret.ts`, `src/take-secret.mjs`.

## Filling in a page

An agent whose page wants what only its owner has, such as a password or a one-time code, asks with `fill` on a question: the site, and a field for each. The reader’s password manager works in a password field. A text field can come filled in, such as with the letters the agent read in a picture on the page: it says “from the agent, please check”, and what is sent goes into the answer, where the agent reads it. Where the page has radio buttons, a menu or checkboxes, the agent gives the options with `select` or `multi_select`. Up to six to choose one from stand beside each other (agent default), more are in a menu; any number can be ticked of a `multi_select`, and none is an answer too. Where the page also takes something else, the agent sets `other`: “Other…” is then the last choice and opens a field to write in, which the answer gives as “other: Vertigo”. The options chosen go into the answer as in “Conditions: Asthma; Knee”, or “none chosen”. Passwords and codes don’t: they go to the Worker’s store by a request of their own, and the answer only names them, as in “Password: given for one use as once:password”. The card retires on acknowledgement. The agent has each typed once, with `type_secret`, on that site alone. All are deleted 15 minutes after they were given, and until then struck out of what the agent’s tools print. They never appear under Secrets. The agent’s machine still runs the browser they are typed into.

The agent’s machine may have stopped by the time the answer comes; it then opens the page again and types what it was given. Puzzles with pictures and codes to scan are for the desktop. Slack shows the question with a link to the card.

Source: `src/fill-ask.ts`, `src/given-once.ts`, `web/fill-card.tsx`, `src/type-secret.mjs`.

## Signing in to a service

An agent that sets up a service signs in on its own desktop with `connect_account` and allows it there. Where the service wants its owner's password or passkey, or ended a sign-in, the agent asks with `connect` on a question: a card with one button, “Sign in to Google”, that leads to the service on any device. The card names the app the sign-in goes through, and that its secret is kept, not in the chat. It closes once the sign-in worked, from the card or from the desktop, and stays after one that didn't.

Either way a card in the chat then says which account, what was allowed, whether the agent or its owner allowed it, and that it lasts until it is removed in Connections. A sign-in for the Send button in another account than the connection's is turned down.

Source: `src/connect-ask.ts`, `src/sign-in-view.ts`, `web/connect-card.tsx`, `web/signed-in.tsx`.

## Plans and topics

**Plan progress (`plan`, `web/plan.tsx`).** When an agent calls `plan` with its ordered steps and count of completed steps (`done`), one line stays above the message box while the agent is running or waiting for approval: the step in hand, “*done* of *total*” and a chevron. Pressing it opens the list over the end of the chat, with each step as done (checked), current (`aria-current="step"`) or ahead; pressing it again, pressing outside, moving the focus outside (such as to the message box) or Escape closes it. The chat itself doesn't move. “Thinking…”, a running command and “Working…” all stand at the end of the chat, above that line. The line goes once the agent stops, also with a question open, or when the agent sends an empty list. A phone on its side leaves it out while its keyboard is up.

**Topics strip (`where_it_stands`, `web/topics.tsx`, `web/topics-line.ts`).** When a conversation holds two or more topics registered via `where_it_stands`, a single-line “Topics” bar appears at the top of the chat. Pressing it opens an overlay grouping topics by state (`yours`, `open`, `later`, `done`) with each topic's note and an “As of …” timestamp. Anyone who can write to the chat gets a **Reply** button on each non-done topic to continue that thread; read-only readers see the list without Reply buttons. Pressing outside, moving the focus outside or Escape closes the overlay.

Source: `src/plan.ts`, `web/plan.tsx`, `src/topics.ts`, `web/topics.tsx`, `web/topics-line.ts`.

## The interaction, event by event

```mermaid
stateDiagram-v2
    [*] --> Open: agent asks
    Open --> Editing: type or choose among several questions
    Editing --> Editing: change answer or take picks
    Open --> Held: pick on lone question, or Skip
    Editing --> Held: Send or Skip all
    Held --> Editing: Undo (fields preserved)
    Held --> Sending: time runs out or page hidden
    Sending --> Open: failed, still open (fields preserved)
    Sending --> Open: batch partly answered, others remain
    Sending --> Closed: received or no longer open
    Open --> Closed: owner writes, agent withdraws or run aborted
    Editing --> Closed: withdrawn or replaced
    Closed --> Open: new question, new identity
```

### Starting

The agent can ask while still working. It sends the whole set every time: at most ten questions, with no options or two to five each. An empty set withdraws them. A question repeated exactly keeps its identity even if other questions have come and gone. A change in its wording, reason, choices, effects or recommendation makes it a **new** question. A pending answer to the earlier one cannot decide the new one.

The first opening of a chat tries to place a question or approval in view. On a long card scroll down for the remaining choices and controls. A question stays open across reading, wakes and other work. Its answers are for the owner of the agent, not another member who can write to it. A child working solely for its parent is directed to put questions to that parent instead.

Source: `src/asks.ts` (`readAsks`), `src/agent.ts` (`ask_owner`, `#report`), `src/outcome.ts` (`attentionOf`), `web/chat.tsx`.

### Ending at once

Skip closes without waking the agent, unless other questions of the same card were answered. In a group it says “Skip all”; this includes questions a person has picked but not sent. The agent learns of the skip with the owner’s next message. During the Skip undo countdown, the form stays mounted (hidden), so pressing **Undo**—or a failed skip request—restores every typed field and choice intact (`web/ask-card.tsx`, `web/questions.tsx`). Changing to an empty text field removes the previous choice from the count. Blank or space-only answers do not count.

### Becoming a run

“Send 2 of 3” submits precisely the two named questions, in question order. The message names the ones still open. A return key in a filled answer field submits the selected answers as well. The page holds the press, then sends it with a unique message ID. An answer greater than 4,000 characters is rejected by the service. If even one of the named questions has already closed, the batch fails rather than silently sending only some of it. Simultaneous answers are settled in order. An owner’s ordinary message supersedes the open set; a member’s message does not.

Source: `web/questions.tsx`, `web/held.tsx`, `web/list-motion.ts`, `src/index.ts` (`messages`, `skip`), `src/agent.ts` (`deliver`, `#settleInOrder`, `skipAsks`), `src/asks.ts` (`settle`, `skip`).

### While the agent works

Answering is sending a message, not an interruption of a tool call. The agent can read it when the run allows. A still-open card can coexist with a live stream or an approval. A second question does not answer the first one. When the owner answers, the list can show the agent going back to work before the next read from the Worker. An approval takes priority over an open question.

### When it ends

If there is no explicit question, suggestions can arrive a few seconds after the answer. A small model says what the answer came to, and whether a bare “Yes” or “No” settles what it asks. Otherwise the agent’s own model, at low effort, reads the last few messages and the answer, not the work, and writes up to three messages: a question about something the answer leaves unexplained, something it left open, or a step further. It may write none. An answer to another agent gets no suggestions, as that agent is the one it speaks to; an earlier question to the owner stays in the list without its buttons. After a wake that ended without a word, the suggestions for the answer before it stay. While agents it started are at work, the answer is not the last word: no messages are written then. They are once those agents are done, whether their results wake the agent or not. “Yes” and “No” to a question don’t wait.

Suggestions are the last thing in the conversation, so they come into view once the answer was read and take no room from it before. They require a live, settled conversation and the same entry number in the list. Writing in the box hides them, not the question card, while none of them is in it as it was suggested. Erasing the draft can reveal them again. On a phone a press doesn’t open the keyboard, so that more can be added; a tap on the box does. Sending a suggested Yes or No hides sending actions for that answer at once. The press names the outcome that offered it. If a different question has arrived, even another Yes/No question, the Worker refuses the old press. An edited draft instead belongs to the person writing it. On failure they can return with an error. Unlike an explicit question the model’s guess that the owner is needed is not a durable request to decide something. Reading clears that guess.

Source: `web/settled.ts`, `web/next-steps.tsx`, `src/next-messages.ts`, `src/outcome.ts` (`judge`, `attentionOf`), `src/agent.ts` (`#judgeRun`, `#suggestNext`, `helperRested`).

## Variants

| | Set before | Changed during |
| --- | --- | --- |
| Device | Same questions on a phone and a wide page. On the phone, moving to the list hides them. | Resizing does not send a reply. The keyboard leaves less room to see a long group. |
| Agent | Explicit questions can arrive before the end. Suggestions follow an answer. | The agent can replace or withdraw the set while you are composing. |
| Access | Only the owner sees the question controls. | Decisions use the current access and question IDs, not the age of the page. |
| Keys | Numbers select on the first unanswered question, including its numbered “Something else…”. Enter sends selections, `Z` undoes the newest held action. | In a field the keys type. Enter on a focused button belongs to that button. |

Source: `web/shortcuts.ts`, `web/palette.tsx`, `web/questions.tsx`, `src/sharing.ts`.

## Cancel and interrupt

| Interrupt | What happens |
| --- | --- |
| Stop | Aborting a run clears its questions. A submitted answer may already be a queued message. A late answer cannot reopen a cleared question. |
| Ordinary message | From the owner it supersedes the open questions on acceptance. It is not a decision about a [gated call](approvals.md). |
| Back, another chat or palette | Unsent choices and words are there again on return, in the chat and in Focus. The countdown is page-wide. Undo also has a keyboard shortcut. |
| Run ends, fails, or another question arrives | A normal answer does not settle a question. The agent can explicitly replace the set. A failure can coexist with a question, and an open question stays above failure so quiet sweeps spare the chat. |
| A schedule, watch or child wakes it | A wake is not an answer. If the agent now has enough, it can withdraw the question. |
| Reload, lock, hide, quit | Hiding dispatches holds early. A reload keeps unsent choices and words. A hard kill can lose a press before dispatch. Pending server questions return with the list. |
| No network, lost stream, sign-out | No new suggested replies while the chat is cut off. A failed answer can show a problem; a lost response may follow an accepted answer. Reopen to check. |
| Another device or member | Editing, skipping or closing a question in one tab preserves answers stored by other tabs. Of two owner answers to the same question, one can be accepted. The other device can still show the old card until refreshed. |
| Archive, move, restore | A move or rename does not answer a question. Stop-and-archive can end the run. Archived questions remain recorded but have no answer controls. Restore makes them available again without sending a message. |
| Resize or cancelled touch | No change to the agent without a completed press. |

## Interactions with other systems

- **Storage.** Questions and accepted messages live with the agent. The list has a copy of open questions. Unsent choices and written fields are kept in device storage (`web/replies-kept.ts`), merged carefully so concurrent tabs do not overwrite one another; the message-box draft is separate.
- **Notifications and unread.** A read, open question is actionable. A guess from the last answer alone is not enough to keep a read chat in Needs you. A question notification is not proof a person read it.
- **Slack, Pi and CLI.** The question is also available as text; see [Slack](../interfaces/slack.md), [Pi](../interfaces/pi-plugin.md) and [CLI](../interfaces/cli.md) for which replies are tied to a particular question.
- **Accessibility.** Each group is labelled with its question, choices report whether they are pressed, and the text field names the question it answers. A held choice is a status with an Undo button.

## Edge cases

- **Text answer vs selected option:** a typed custom answer cannot coexist with a silently selected option or enable an empty Send.
- **Repeated `shows` page without `pi.onShow`:** rejected by `ask_owner` so nothing is asked.
- **One-time `fill` values:** expire after 15 minutes even if the agent's sandbox was asleep, and are redacted from tool output until deleted.
