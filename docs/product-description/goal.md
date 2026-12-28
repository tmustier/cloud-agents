# Goal: complete the cloud-agents product description

You are working in `docs/product-description/` on the branch `product-description` of `tmustier/cloud-agents`. Read `README.md`, `glossary.md`, `foundations/agent-states.md`, `foundations/turn-model.md`, `foundations/navigation.md`, `foundations/objects.md` and the pilot `list/answers-from-the-list.md` first. The README defines the template, the fixed variant rows, the fixed interrupt rows and the fixed order of concerns. The pilot is the exemplar for structure; go deeper than it where your feature is bigger.

## Why this exists

Thomas Mustier, the owner, wants to rethink the product's interfaces "from overall to small details and interactions … we don't need to be wedded to how anything works now". An agent leading that rethink will read every document in full as raw material. It has not seen what you will see. So: depth of observation beats polish; quote exact words, numbers and labels; say where each claim comes from (file, test, or "seen in the preview / the offline Worker at 390×844 / 1440×900"); mark your own inference as inference; say what you could not see.

What matters most, in order:

1. **What looks wrong.** Every inconsistency, dead end, surprising behaviour, state shown wrongly or not at all, same thing with two names or two things with one name, phone and desktop differing for no reason, an interrupt handled badly or not at all. Not only bugs: also "works as coded and is still wrong for a person". Verified against the running page where you can.
2. **Every implicit state machine** in your area: a set of booleans, refs, timers or columns that together form states. Name the file, the states, what moves between them, and what combinations nobody chose.
3. The description itself.

## Source of truth

The repository is checked out where you are; this branch was cut from `503c472` and the source under `src/`, `web/`, `cli/`, `clients/`, `test/`, `scripts/`, `offline/` is that commit. Do not modify anything outside `docs/product-description/`. Do not merge `main` (it is moving; if you look at it and see your area changed, say so in your document).

For each document read, in this order: the page's component and its hooks (`web/`); the shared models (`clients/pi-roam/agent-*.ts`, `chat-model.ts`); the Worker side (`src/index.ts` route, `src/control.ts`, `src/agent.ts`, the feature's own file); the tests (`test/*.test.ts`, `clients/pi-roam/*.test.ts`, `test/offline.e2e.test.ts`); `web/page.css` for what differs by width.

## Running it

- `node scripts/preview-page.mjs 4173` builds the page and serves it with invented agents (read the top of the file for what exists and the switches `PREVIEW_SLOW_MS`, `PREVIEW_ROLE`, and that a message containing "fail" is refused). Quickest way to see most states.
- `npm run dev:offline` runs the real Worker with a stand-in model (`offline/`), so sending, steering, stopping, approvals and schedules really happen. Read `offline/start.ts` and `offline/model.ts` for how to make the stand-in do things.
- Drive with `agent-browser`: `agent-browser set viewport 390 844 2` (phone) and `agent-browser set viewport 1440 900` (desktop), `open`, `snapshot -i`, `click @e3`, `fill`, `press`, `screenshot /abs/path.png` then look at the file. For touch-only behaviour (swipes) dispatch touch events with `agent-browser eval` or say you could not.
- Try the interrupts for real where you can: reload mid-action, a second tab (`agent-browser` tabs), going offline (`agent-browser set offline on` if available, or stop the server), the agent finishing while text is in the box.
- Keep screenshots that show something wrong or surprising under `docs/product-description/pictures/<your cluster>/` with a telling name, and reference them from the document.

## Writing rules

- The eight-section template in the README for every feature document. Screens with no run in them still fill all five phase slots and every interrupt row; "No effect." is an answer, an empty cell is not.
- Variants and interrupts in tables with the README's rows in the README's order. Concerns in the README's order.
- Use the glossary's words. Do not edit `glossary.md`; put new terms in `raw/<your cluster>-glossary.md` as full paragraphs in the glossary's style.
- Describe what a person sees and does. Mechanism in `> Technical note:` quotes. End each section that makes load-bearing claims with a `Source:` line naming files.
- Sentence case headings. Plain, direct English. No hedging, no marketing, no proposals for a redesign (say what is wrong, not what to build).
- One Mermaid `stateDiagram-v2` per interaction.
- End with `## Open questions and verification`: what was seen and where, what was only read, what looks wrong; then ``Verified against tmustier/cloud-agents commit `503c472` ``.
- Link to the foundations instead of restating them. If you find a foundation or the glossary wrong, do not edit it: say so in your raw file under "Corrections".

## What to hand back

Besides your documents, write `raw/<your cluster>.md` with three sections:

1. `## Triage candidates`: one entry per thing that looks wrong, each with: a title that states the wrong behaviour; where the owner meets it; what happens / what was expected; how to reproduce; why, from the code (file and function or line); severity (`high`: loses work, a dead end, one action doing two things, silently different from what was confirmed, or affects everything; `medium`: wrong but recoverable, an inconsistency; `low`: cosmetic, copy); `fix` or `product call`; and **Status**: `seen` (where, at what size) or `read only`.
2. `## State machines`: as in `state-machines.md`.
3. `## Corrections`: anything in the glossary, foundations or pilot that your reading contradicts.

Commit often with `docs: add <path>` and push to `product-description` (`git pull --rebase origin product-description` first; you only touch your own files, so there are no conflicts). Commits are by Thomas Mustier `6326440+tmustier@users.noreply.github.com`. Your last message should name the files, the commit, the five most important things you found, and what you could not see.

## Things already established (do not re-derive, do not contradict)

- Narrow is under 860 px; wide is 860 px and over. Touch (`pointer: coarse`) only changes Enter in the message box: Enter sends with a pointer, ⌘/Ctrl+Enter sends with touch.
- Run states are `running`, `waiting_approval`, `idle`, `failed`, `stopped`. The page's "working" means `running` only. *Busy* means `running` or `waiting_approval`.
- *Unread* and *needs you* are computed for the owner only, per `foundations/agent-states.md`. A question or failure keeps needing you after it is read, until the agent runs again or is archived.
- The list's *mark* is for the whole family, in the order needs you, failed, working, unread, done, none. The name, time, signs and status line are the head agent's.
- The list is read every 5 s while visible. The chat has a live link drawn every 80 ms, reopened after 45 s of silence (5 s on return), retried from 0.5 s doubling to 15 s.
- The judge labels an ended run within about a minute: title (first run), status line (≤ 12 words), needs an answer, ≤ 3 replies of ≤ 60 characters. Only "Yes" and "No" are sent as they are.
- The owner is told (web push; Slack only if no signed-in device took the push) 15 s after judging about an owed, non-child run that asks or failed, unless seen or already told.
- Quiet is 3 days; auto-archive is 7 days; an approval waits 24 hours.
- The message box steers a working agent; replies, Ship, Review and list answers queue but are offered only at rest. Stop (button) ends the run and returns withdrawn messages to the box; "Stop it and its agents" also removes schedules, watches, portals and shuts the sandbox down.
- Archiving is for a whole family, refused while any member is busy, ends schedules and watches for good, and marks the last answer seen. "Restore" restores the family; a message restores one agent.
- Drafts are kept in the tab at once and on the Worker after 0.7 s; nothing a person wrote is kept on the device for good.
- Document ownership: `chat/sending.md` owns send, steer, queue, stop, "Sending…", failure and retry. `chat/composing.md` owns what is in the box before the press. `chat/transcript.md` owns how entries show, folding and scrolling. `chat/next-steps.md` owns the row of buttons above the box. `chat/approvals.md` owns approval cards in both places. `chat/archiving.md` owns every way to archive and restore. `list/list.md` owns groups, order, marks, filters and folds. `global/notifications.md` owns push, the bell and what Slack is told.
