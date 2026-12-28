# Checks and evidence

The [description](../README.md) is about the app on 28 December 2026. The [verdict tables](../verdicts/) link observed effects to code, tests and unresolved choices. They are not a claim that every interruption was reproduced on every device.

## What ran

| Surface | Evidence and limits |
| --- | --- |
| Code, formatting and types | `npm run check`; `npm test` (875 tests in 106 files); `npm run check:clients` (69 tests). Includes row state, quiet periods, approvals, question meaning, settled-end receipts, send ordering, archive scope, projects, secrets, member status, Pi sessions and CLI behaviour. |
| State checks | `npm run test:state` explores the sandbox and child-delivery models, checks recorded transitions against them and exercises competing events in the code. The offline Worker supplies additional child traces. See [scope and assumptions](../../../specs/README.md). |
| Invented lists and conversations | `node scripts/preview-page.mjs 4193`. Phone and wide layouts, including 402×780, 390×844, 1024×768 and 1440×900. The preview is useful for layout, not evidence of delivery. For example, a previous preview’s timer finished a stopped run; that fixture now stops too. |
| Random interaction | `npm run test:ui` (737 actions at 402×780) and `npm run test:ui -- 120 1424 850` (604 at 1424×850) reported no broken rules on `71e0f83`. [Page rules](../../../test/ui/page.rules.ts) include visible choices matching submitted answers, similar rows lining up, press feedback and clearance for the last row. These are samples, not exhaustive paths. |
| Local Worker | `npm run test:offline` runs [the actual Worker and page](../../../test/offline.e2e.test.ts) with a stand-in model, disposable local state, simulated providers and browser windows. All 80 tests passed on `71e0f83`. Individual cases below can be selected with `-t`. `npm run dev:offline` opens the same kind of Worker for manual inspection. |
| Test deployment | `npm run test:e2e` deploys a disposable Worker and uses real agents. The combined run on `71e0f83` passed 28 tests. Five GitHub-dependent cases were skipped: repository start, repository secrets, setup reuse, repository profile registration and a job with repository credentials. The sandbox’s outbound GitHub login is not an `E2E_GITHUB_TOKEN` for another Worker. |
| Other clients | Pi 1.12.0 talking to the offline Worker, plugin model and server tests, CLI parsing tests, signed Slack event replay and locally rendered messages. [Pi](../interfaces/pi-plugin.md), [CLI](../interfaces/cli.md) and [Slack](../interfaces/slack.md) describe the actual boundaries. |

## After the main review

The [main release](https://github.com/tmustier/cloud-agents/commit/725d7eb) added only documentation after `71e0f83`. It included 23 extra findings (22 fixed). The [Stop and Slack follow-up](https://github.com/tmustier/cloud-agents/commit/0164dd7) brings that to 25 (24 fixed). On `0164dd7`, 877 unit tests, 69 client tests and 81 offline tests passed. The phone run covered 688 actions with no broken rules. Two new failure cases:

- **SE-20:** delay a send while Stop is in flight. Queue a new send before the catch-up has finished. The new send waits for that check. If Stop itself fails, it still waits for the earlier send (`test/phone.test.ts`).
- **S23:** post a signed Slack button press for an open question after archiving. The local Worker previously accepted it (200); it now rejects it (409), leaves the question intact and accepts it after Restore (200). This is a signed replay, not a message sent to a Slack workspace.

The two original counts that changed later were **178 fixed → 179** and **64 gone → 63**. The scrolling Settings release brought back S-19. A fresh visit with all remote reads blocked gave eight notices in one page. [The fix](https://github.com/tmustier/cloud-agents/commit/1111d7b) uses one retry and keeps Voice. The phone regression checks that the retry control is below the header and that the requested part comes back. An open project edit also survived a failed refresh and successful retry in the preview. This is the same original finding, not a 26th new one.

### Correct notifications and late failures

The [Stop, Slack and Settings release](https://github.com/tmustier/cloud-agents/commit/147320d) passed 881 unit, 69 client, 83 local and 28 deployed tests, with the same five GitHub exclusions. Phone and desktop checks sampled 804 and 597 actions. This is the baseline of the [149 reconsidered reports](../remaining.md).

The next group changed the treatment of six original reports and H-29. The [new Slack tests](../../../test/offline.e2e.test.ts) all failed on that baseline with just a local Slack Web API stand-in and passed with the changes. In particular:

- **AP-15/G-8:** two requests encountered HTTP 503. Stop one and restart the Worker. After a minute, only the pending one is posted. [SQLite tests](../../../test/approval-alert.test.ts) also cover an unavailable route, deadlines, identical arguments and the interval between a successful post and registering its thread.
- **G-24/INS-11:** a child asked by the owner can now notify them. An alert and a different question arrive separately; an explicit question repeated verbatim by a direct alert arrives once. This is an identity and text check, not semantic matching of paraphrases.
- **S10:** request a private copy with `!approvals`, refuse on the page, and check that the two exact Slack timestamps are updated without buttons. It cannot discover copies from before tracking started, or edit messages after Slack permanently refuses access.
- **H-29:** accept a manual compaction, fail it later, restart the Worker and open on a phone. Its saved failure is visible until superseded. A retry can succeed. **INS-22:** the last tool step and its progress cannot substitute for an empty or failed reply. See [the answer-boundary tests](../../../test/last-said.test.ts).

**Release checks.** The combined build at `84a0e62` includes the concurrent phone text layout and Restore changes. Production-mode builds before and after merging the new offline runner (`ba9816c`) matched across all 346 output files. `9950d0c` changes the two new tests to restart that same prebuilt Worker. After testing the busy Archive by its commitment rather than racing Dismiss, the prebuilt Worker passed 89 of 89 offline cases (`aa1b74f`). Separating four independent portal startup outcomes kept each within the standard test deadline (`1e1185f`); `npm run check`, 910 unit tests, 69 Pi tests and nine model configurations passed. `test:ui` tried 724 actions at 402×780 and 570 at 1424×850 without a broken rule. The combined live suite passed 28 tests, with the same five missing GitHub cases.

The first of the three groups reached production in [154e554](https://github.com/tmustier/cloud-agents/commit/154e5546d91bf6ca1c6eeddc6d01085459e7487a), with the profile-loading repair, updated runtime and reactions. [Workers Builds](https://github.com/tmustier/cloud-agents/runs/162100449729) finished on 28 December at 23:02 UTC.

### Second group: a second writer, a failed refresh and the right Slack thread

- **CO-11:** two devices edit one draft with clocks two days apart. Both survive, sending one keeps the other, and repeating an acknowledged edit does not revive it. A first integrated run reached 95/96: a receipt or window focus during Open draft could silently cancel the switch. The regression interleaves the two reads; the explicit choice now wins. See [draft tests](../../../test/drafts.test.ts) and the two-device Worker test.
- **L28/W-12:** lose a refresh deep in the list, see the same stale-data warning until a successful read, and replay an older repository result after a close or merge. See [the Worker tests](../../../test/offline.e2e.test.ts) and [repository transitions](../../../test/landing.test.ts).
- **S18:** a reply to a job alert has no agent to prompt. A reply to a cost alert belongs to the investigator already named in the thread. A fresh Slack message still starts an agent.

`5c97d66` passed checks, 947 unit tests, 74 client tests, 96 offline tests and eight model configurations. This integration also includes the separate workspace persistence fix: [the sandbox tests](../../../test/sandbox.test.ts) exercise the storage implementation itself; [SandboxLifecycle](../../../specs/SandboxLifecycle.tla) checks the remaining model.

The [second group](https://github.com/tmustier/cloud-agents/commit/e359bf98c2e5e3181eda98a4c3ff24124fe52323) also passed the real-model deployment (28 tests, five GitHub skips), 790 phone and 556 desktop actions. [Workers Builds](https://github.com/tmustier/cloud-agents/runs/162104978311) finished on 28 December at 23:11 UTC.

### Third group: decisions, access and touch

- **AP-14, AP-18:** before the change the pending card had no author link. The [Worker test](../../../test/offline.e2e.test.ts) creates a local member token, follows [Alex’s link](../pictures/current/approval-writer.png) in the 402 px page, queues another call with the same arguments, refuses one and approves the other. It checks the two signed Slack copies and their edits, opens both [decision records](../pictures/current/approval-history.png), checks their limited fields and checks that access ends when sharing ends. [Client tests](../../../clients/pi-roam/test/chat-model.test.ts) also reproduce and prevent a provider’s reused call ID from relabelling an earlier refusal as success.
- **S-20, S-22, S-23, ST13, ST21, ST22:** compare an ordinary member, an admin, the permanent deployment owner and a demoted admin. An admin demotes themselves after a warning. They cannot promote themselves again (403); the deployment owner, the only other admin, restores them. Compare the list count with the total affected by a project change. With 24 affected, “Show them” lists ten and says “and 14 more”. In the provider stand-in, “Sign in again” opens the sign-in after a refusal; only transient faults offer a retry. See [Settings](../global/settings.md), [projects](../chat/projects.md) and [sharing](../chat/sharing.md).
- **PD-16, PD-25, TR-22:** Chrome touch checks use actual pointer events. The [phone limits](../cross-cutting/phone-and-desktop.md) remain explicit: individual diff lines and dense chart marks are not each 44 px. [Timeline tests](../../../test/timeline.test.ts) cover simultaneous clipped and complete calls, patch-only displays and fresh output after expansion.
- **INS-13, PI-16, PI-29:** compare the runner’s offered tools and its file header with the sandbox’s. In the [Pi plugin](../interfaces/pi-plugin.md), leave one approval pending and refuse another, then cancel one delayed watch removal without interfering with the other. The Chrome test checks the recipients, subject, body and deadline and confirms a draft ID alone has no Approve button.

**Release checks.** [27924a4](https://github.com/tmustier/cloud-agents/commit/27924a4e1d646ea53479559cd4bafdf33a0d4938) passed formatting, lint, types, 1,003 unit tests, 76 client tests, two finite models and 194 selected implementation tests (part of the 1,003). The browser took 775 phone and 526 desktop actions without breaking a rule. The real deployment passed 28 tests; the same five GitHub cases lacked a token. The first integrated offline run passed 110/111. A delayed synthetic 45 px flick failed to go back: the harness relied on two 16 ms timers which could take longer than the velocity window. [The test](../../../test/offline.e2e.test.ts) now gives those events explicit timestamps and checks a fast and a slow drag over the same distance. The production swipe code did not change. All 111 cases passed with the shorter offline alert clock.

A previous desktop run flagged a Zoom out press. The map had changed from zoom 16 to 15, with 48 tiles both times. The [press property](../../../test/ui/page.rules.ts) now also checks the tile URLs. A blocked zoom still fails. The offline map regression checks the change of zoom level directly.

## Paths worth repeating

| Situation | Reproduction and expected observation | Evidence |
| --- | --- | --- |
| Stopped approval | Park an email, Stop, then park the same email on a fresh task. The first button cannot send the second email. Two simultaneous presses on a live call retain one recorded decision. | Offline “withdraws only the stopped call” and “keeps one delivered decision”; [before Stop](../pictures/current/while-approval.png) · [after](../pictures/current/after-stop.png). |
| A changed question | Pick a reply, choose to write instead and leave it empty. Only visible answers count. Change the action behind an option or replace Yes/No with a new question before the press reaches the Worker. The stale submission cannot act on it. | `test/asks.test.ts`; offline “ties a one-press suggested reply”, “settles a question once” and “keeps a question for Restore”; [writing](../pictures/current/own-words.png) · [changing a pick](../pictures/current/changing-a-pick.png). |
| Stop and an outstanding send | Delay the first send, Stop, then start another turn. The catch-up checks just the pending operation ids. An unsent draft survives. Another writer’s withdrawn text and files remain in history. | `test/phone.test.ts`; offline “does not abort a newer turn”, “shares an agent with another member” and “steers by default”; [stopped run](../pictures/current/run-stopped.png). |
| Stop a family | Stop a family containing an idle child with an open question. The original question still needs an answer. | Offline “keeps an idle agent’s question”; [menu](../pictures/current/phone-menu.png). |
| Archive a schedule | Try Archive on an idle scheduled agent. See what would end. Cancel, then end the schedule separately and undo it. Confirm the schedule still exists after the hold. | `test/archive.test.ts`; offline “warns before archiving a schedule”; [sheet](../pictures/current/archive-with-schedule.png) · [watch Undo](../pictures/current/undo-watch.png). |
| A start leaves its screen | Press +, slide to a project, send and swipe away. A delayed success must not pull the owner back. Reload before a successful response and check that the accepted task is not offered again. | Offline “starts a new agent in a project”, “stays in the list” and “doesn't bring back an accepted new task”; [phone project choice](../pictures/current/plus-projects.png) · [short viewport](../pictures/current/start-without-github.png). |
| Family and reader | Expand Offline mode. Two active descendants and three finished ones have different affordances. A direct child question is not cleared by reading a report in its parent. | [Expanded family](../pictures/current/active-children.png), `test/agent-rows.test.ts`, `test/sections.test.ts`. |
| Map and file | Pick two places from full-screen details, then open a photo. Check the topmost hit target, not just whether the viewer mounted. Collapse a turn that sent a file with a note. The note is still beside the file. | Offline “renders a native interactive map” and “shows the note under a finished file”; [photo](../pictures/current/place-photo.png) · [file](../pictures/current/file-note.png). |
| Settings forms | Try creating a secret with an existing name in the same scope, editing a disabled member and opening a project after the repository lookup failed. | `test/secrets.test.ts`, `test/members.test.ts`, `test/agent-projects.test.ts`; [Settings](../global/settings.md). |

No physical iPhone, VoiceOver, locked-phone notification delivery, real email recipient, production Slack room or full-duration cookie-expiry and backup-retention clock was used for this review. A visible end does not prove that a person read it. A successful push request does not prove its notification appeared. The late judge/Skip ordering was inspected in code, not forced against a remote judge.

## Counting the review

Count numbered level-three and level-four headings in each [original note](../raw/) before its “State machines” heading. Join their IDs to the first column of the [verdict tables](../verdicts/). The 425 source IDs each occur once in the decisions. The other 25 verdict IDs are new findings. Count the 44 later headings by **file and ID**, since P23 is reused. S1 and S-1 are different. The original 24 B cases have a separate [crosswalk](../bug-triage.md#pilot-b-01-to-b-24), not a second vote. The high subset includes AP-17’s high component.

<details>
<summary>Recount and check for missing or repeated IDs from the repository root</summary>

```sh
node --input-type=module <<'JS'
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
const notes = dir => {
  const base = `docs/product-description/${dir}/`;
  return readdirSync(base).filter(f => f.endsWith('.md')).map(f => readFileSync(base + f, 'utf8'));
};
const headings = /^#{3,4} ([A-Z]+-?\d+)/gm;
const original = new Map();
let machines = 0;
for (const text of notes('raw')) {
  const [findings, ...later] = text.split(/^## State machines/im);
  machines += [...later.join('').matchAll(headings)].length;
  const items = [...findings.matchAll(headings)];
  for (const [i, item] of items.entries()) {
    const id = item[1];
    const body = findings.slice(item.index, items[i+1]?.index);
    const severity = body.split('\n').filter(l => /Severity/i.test(l)).join(' ');
    const level = ['high','medium','low'].find(s => new RegExp(`\\b${s}\\b`,'i').test(severity));
    assert(!original.has(id) && (level || id === 'S22'), id);
    original.set(id, level ?? 'low');
  }
}
const decisions = new Map();
for (const text of notes('verdicts')) {
  for (const [,id,reason] of text.matchAll(/^\|\s*([A-Z]+-?\d+)\s*\|\s*(fixed|gone|duplicate|kept|left)\s*\|/gm)) {
    assert(!decisions.has(id), id);
    decisions.set(id, reason);
  }
}
for (const id of original.keys()) assert(decisions.has(id), id);
console.log({ findings: original.size, machines, additional: decisions.size - original.size });
for (const group of ['high','medium','low','additional']) {
  const totals = { fixed: 0, gone: 0, duplicate: 0, kept: 0, left: 0 };
  for (const [id, value] of decisions) if ((original.get(id) ?? 'additional') === group) totals[value]++;
  console.log(group, totals);
}
JS
```

</details>
