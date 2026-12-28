# cloud-agents product description

A written description of the user experience of cloud-agents as it is at commit `503c472`: what the owner sees, what they can do, and exactly what happens when they do it. It is working material for a rethink of every interface, not documentation to publish. Depth of observation beats polish.

Three files matter most to the rethink and are kept current as the rest is written:

- [glossary.md](glossary.md) and [foundations/](foundations/): the objects, their states, and what each state is called in each place.
- [bug-triage.md](bug-triage.md): everything that looks wrong, including what works as coded and is still wrong for a person.
- [state-machines.md](state-machines.md): every implicit state machine found, and where it lives.

## Purpose

cloud-agents is, from the owner's point of view, a large state chart. The owner moves through it with taps, swipes, key presses, messages, and commands. Unusually, the chart also moves by itself: agents work for minutes or hours with nobody watching, wake themselves (schedules, GitHub and Worker watches, child agents reporting back), and start other agents. Most of that behaviour is defined implicitly, spread across React state in `web/`, a list model shared with the Pi plugin in `clients/pi-roam/`, the Worker's `Agent` and `Control` Durable Objects in `src/`, and the tests. No single place says, in plain language, "when the owner does X this happens, and this is what happens if the agent finishes halfway through."

This project is that place. It describes the page (`web/`, served by `src/web.ts`) at its defaults, on a phone (390×844) and on a desktop (1440×900), and then one document each on how the same objects and events appear in Slack, the command line, the Pi plugin, and in what the agent itself is told about writing for its owner.

### What this is not

- Not API documentation. The repository's `README.md` and `docs/architecture.html` have that.
- Not organised by package. A behaviour is described once, where the owner meets it.
- Not a design. Proposals belong to the rethink; here "what was expected" appears only in triage entries.

## Conventions

- Describe the experience, not the code. "The box empties at once and the message shows greyed with 'Sending…' under it", not "`useSending` adds an entry".
- Technical detail goes in block quotes prefixed `Technical note:`, only when the mechanism changes what a person would expect. Because this feeds a redesign, every load-bearing claim also names its source file in a short `Source:` line at the end of a section; that is the one allowed departure from the skill's "no code" rule.
- Quote the exact words, numbers and labels the interface shows, in double quotes.
- Sentence case for headings.
- The [glossary](glossary.md) owns the words: *agent*, *run*, *turn*, *needs you*, *unread*, *working*, *resting*, *owed*, *mark*, *narrow* and *wide*.
- Mark what was only read from code, what was seen in the preview (invented agents), and what was seen in the offline Worker (real sending, stopping, approvals, schedules).
- When a behaviour is surprising, say so plainly and say why if the code gives a reason. If it looks wrong, it goes in "Open questions and verification" and from there to `bug-triage.md`.

## The work

### Document template

Every feature document uses the same eight sections so that documents are comparable and nothing is skipped.

1. **Summary.**
2. **The simple case.**
3. **The interaction, event by event.** The unit of interaction is a *turn*: the owner does something to an agent, the agent may work for a long time, and the result comes back, possibly when the owner is elsewhere. Its five phases, in every document, under these headings:
   1. **Starting** — what the owner does first and what is decided at that instant.
   2. **Ending at once** — the short path: nothing sent, a local answer, a refusal.
   3. **Becoming a run** — the moment the action is committed and the agent (or the server) takes over; what can no longer be taken back.
   4. **While the agent works** — what updates live, what the owner can do meanwhile, here and elsewhere.
   5. **When it ends** — what is committed, what the list, the chat, notifications and the other interfaces show, and where the owner is left.

   For features with no agent run in them (pinning, folding a group, a settings form) the same five slots are the phases of the action itself, and "Becoming a run" is the moment the request leaves the page. Include a Mermaid `stateDiagram-v2` of the states the owner passes through.
4. **Variants.** A table with these rows, in this order, and two columns, "Set before" and "Changed during":
   1. Device: narrow (under 860 px, one screen at a time, touch) or wide (list beside chat, pointer and keyboard)
   2. The agent's state: working, at rest, needs you (approval, question, failure), stopped, archived
   3. Whose agent: own, shared to read, shared to prompt
   4. Kind of agent: started by the owner or by another agent; in a sandbox or on a runner; in a project and repository or in none
   5. Keys held: Enter, Shift, ⌘/Ctrl, Escape
5. **Cancel and interrupt.** The same rows in the same order in every document, two columns ("Before it becomes a run", "While the agent works"), every cell filled:
   1. Stop (the Stop button, "Stop it and its agents", `!stop`, `cloud-agents stop`)
   2. Sending another message meanwhile (steer or queue)
   3. Going elsewhere in the page (another agent, the list, the palette, back)
   4. The agent finishes, asks or fails while the owner is in the middle of this
   5. An approval or another agent's question arrives
   6. The agent is woken by something else (a schedule, a watch, a child's report, another person)
   7. Reload
   8. The page is hidden or closed and shown again (phone locked, tab in the background, app closed)
   9. The network is lost, the server can't be reached, or the stream goes silent
   10. The sign-in runs out
   11. The same agent is open on a second device or tab, or another member prompts it
   12. The target changes underneath: archived (by hand, by itself, after seven days), restored, renamed, moved, stopped by its parent, its sandbox replaced
   13. The window changes: narrow to wide or back, the on-screen keyboard opens, a touch is cancelled
6. **Interactions with other systems.** One bold-led paragraph each, in this order: **Access and sharing.** **What is kept, and where** (the Worker, this tab, this device). **Parents and children.** **Archived agents.** **Offline and reconnection.** **Other devices and members.** **Notifications and unread.** **Slack, the command line and Pi.** **Phone and desktop.** **Keyboard and assistive technology.**
7. **Edge cases.**
8. **Open questions and verification.** What was read but not seen; what was seen and where; what looks wrong. Ends with ``Verified against tmustier/cloud-agents commit `503c472` ``.

Item 5 matters most.

### Method

1. Read where the state lives (`web/*.ts(x)`, `clients/pi-roam/agent-*.ts` and `chat-model.ts`, `src/agent.ts`, `src/control.ts`, `src/outcome.ts`, `src/index.ts`).
2. Read the matching tests (`test/*.test.ts`, `test/offline.e2e.test.ts`, `clients/pi-roam/*.test.ts`).
3. Draft.
4. Try it: `node scripts/preview-page.mjs` at `http://localhost:4173` (invented agents; the file's top lists them and its switches) and `npm run dev:offline` (the real Worker with a stand-in model), with `agent-browser` at 390×844 and 1440×900.
5. Record what was seen, and file what looks wrong.

### Scope decisions

- **Source.** `tmustier/cloud-agents` at `503c472` ("Start an agent to find out why when a day's Cloudflare costs jump…"), the commit this branch was cut from. `main` moved during the work (Thomas's other agents were changing how a waiting agent and an archived one show); where a document saw that, it says so. Documents do not mix commits.
- **Surface.** The page at defaults, one admin owner, plus the views of a shared agent. Slack, the CLI, the Pi plugin and the agent's own instructions get one document each rather than the full treatment.
- **Out of scope.** The Mac runner's installation, deployment, secrets egress and the container image, except where the owner sees them in the page. The knowledge base sites.
- **Verification.** Each document records its own hands-on pass in "Open questions and verification"; `verification/` holds the protocol and the P1 checklist rather than a row for every claim. A full row-per-claim pass would cost more than it gives a redesign.
- **Interaction shape.** As in the template above. The interrupt rows and the order of concerns are fixed.

## Structure

```
README.md                         this file
goal.md                           standing instructions for whoever drafts
AGENTS.md, CLAUDE.md              entry points for agents
glossary.md                       the vocabulary
state-machines.md                 every implicit state machine found and where it lives
bug-triage.md                     everything that looks wrong, deduplicated
raw/                              each drafter's unmerged triage candidates, glossary additions and state machines
verification/README.md            how to run a pass, and the P1 checklist with results

foundations/
  objects.md                      agent, project, conversation, entry, turn and run, message kinds, files, approvals,
                                  schedules, watches, portals, landings
  agent-states.md                 every state an agent can be in, what each is called in each place, how one becomes another
  turn-model.md                   how a message becomes a run: send, steer, queue, stop, end, judging, telling the owner;
                                  everything that wakes an agent
  navigation.md                   addresses, the two layouts, back, what is kept where, the live stream, polling, sign-in

list/
  answers-from-the-list.md        PILOT. "Yes" and "No" under a row that asks
  list.md                         groups, order, rows, marks, filters, folding, resting, "Archive done"
  row-swipes.md                   left for Pin and Archive, right for Read and Unread
  child-agents.md                 agents started by agents: in the list, in the chat, in the title

start/
  new-agent.md                    the new-agent screen: task, project, repository, model; dragging + onto a project

chat/
  sending.md                      send, steer, queue, stop: the hardest area
  composing.md                    the message box: drafts, attachments, @ files, / commands, quotes, line-comment chips
  transcript.md                   what a conversation shows: messages, answers, steps, folded turns, reports, events,
                                  markers, errors, earlier messages, scrolling, copy, quote, link
  made-things.md                  files, pictures, before and after, started agents under a turn
  approvals.md                    approval cards, in the chat and above the list
  next-steps.md                   suggested replies, Ship, Review, Archive, Next
  watches-schedules-portals.md    the chips under a chat, and what each stop does
  portal-and-desktop.md           the portal view and the sandbox's desktop
  changes.md                      Changes, the diff, line comments
  header-and-menu.md              the title bar, the ⋯ menu and the bottom sheet: rename, pin, mark unread, compact, stop
  model-context-cost.md           model and thinking, context, cache, cost, "Tokens and cost"
  sharing.md                      who can open an agent; reading and prompting someone else's
  archiving.md                    archive, restore, archive by itself, after seven days, "Archive done"
  projects.md                     projects as the owner meets them: groups, moving, new-in-project, settings

global/
  palette-and-shortcuts.md        ⌘K, search across agents and messages, commands, every shortcut
  notifications.md                the bell, web push, what is sent when, and Slack alerts
  usage.md                        the Usage screen
  settings.md                     the Settings screen, part by part

interfaces/
  slack.md                        the same objects and events in Slack
  cli.md                          the same in `cloud-agents`
  pi-plugin.md                    the same in Pi
  agent-instructions.md           what the agent is told about writing for its owner, and what the page does with it

cross-cutting/
  phone-and-desktop.md            every difference between narrow and wide, and whether it has a reason
  interrupts.md                   reload, hidden page, lost network, signed out, second device: one pass across the page
```

## Coverage

Status is `not started`, `drafted`, or `verified` (hands-on pass recorded in the document).

| Document | Status |
| --- | --- |
| glossary.md | drafted |
| state-machines.md | drafted |
| bug-triage.md | not started |
| verification/README.md | not started |
| foundations/objects.md | drafted |
| foundations/agent-states.md | drafted |
| foundations/turn-model.md | drafted |
| foundations/navigation.md | drafted |
| list/answers-from-the-list.md | verified |
| list/list.md | verified |
| list/row-swipes.md | verified |
| list/child-agents.md | verified |
| start/new-agent.md | verified |
| chat/sending.md | verified |
| chat/composing.md | verified |
| chat/transcript.md | verified |
| chat/made-things.md | verified |
| chat/approvals.md | verified |
| chat/next-steps.md | verified |
| chat/watches-schedules-portals.md | verified |
| chat/portal-and-desktop.md | verified |
| chat/changes.md | verified |
| chat/header-and-menu.md | verified |
| chat/model-context-cost.md | verified |
| chat/sharing.md | verified |
| chat/archiving.md | verified |
| chat/projects.md | verified |
| global/palette-and-shortcuts.md | verified |
| global/notifications.md | verified |
| global/usage.md | verified |
| global/settings.md | verified |
| interfaces/slack.md | drafted |
| interfaces/cli.md | verified |
| interfaces/pi-plugin.md | not started |
| interfaces/agent-instructions.md | verified |
| cross-cutting/phone-and-desktop.md | not started |
| cross-cutting/interrupts.md | not started |

## Reference

- `web/`: the page. `main.tsx` (the one screen), `agent-list.tsx`, `chat.tsx`, `chat-rows.tsx`, `message-box.tsx`, `draft.ts`, `sending.ts`, `next-steps.tsx`, `approvals.tsx`, `hooks.ts` (routes, polling, the live stream, seen), `kept.ts` (what a tab remembers), `palette.tsx`, `notifications.tsx`, `usage.tsx`, `settings*.tsx`, `page.css`.
- `clients/pi-roam/`: the Pi plugin, and the list and chat models the page shares with it: `agent-groups.ts` (groups, order, marks, resting), `agent-tree.ts`, `agent-landing.ts`, `chat-model.ts` (rows, steps, turns, made things), `schedule-label.ts`.
- `src/outcome.ts`: the judge that labels an ended run, `attentionOf` (unread and needs you), when Slack is told.
- `src/agent.ts`: the agent itself: what it is told (`buildPreamble`), delivery, stop, the reconcile loop that reports state, judging, telling, archiving by itself.
- `src/control.ts`, `src/agent-rows.ts`: the list's rows as stored; archive, restore, seen, pinned.
- `src/quiet.ts`: archiving after seven days. `src/approvals.ts`. `src/schedule.ts`, `src/schedules.ts`. `src/github-watch*.ts`, `src/worker-watch*.ts`. `src/landing*.ts`. `src/sharing.ts`.
- `src/index.ts`: every HTTP route, and Slack's commands. `src/slack.ts`. `cli/cloud-agents.ts`.
- `test/`: `outcome.test.ts`, `agent-rows.test.ts`, `quiet.test.ts`, `settled.test.ts`, `drafts.test.ts`, `phone.test.ts`, `web.test.ts`, `shortcuts.test.ts`, `offline.e2e.test.ts`; `clients/pi-roam/*.test.ts`.
- `scripts/preview-page.mjs`: the page with invented agents. `offline/`: the real Worker with a stand-in model.
