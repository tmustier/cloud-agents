# Waiting, Scheduled and open portals

## Summary

An agent can be at rest **because it is waiting**, not because the job is over. A GitHub watch, runner watch or one-off schedule gives it a reason to go on. A repeating schedule or Worker watch is an ongoing job. A portal is a way into a running app, not an instruction to wake the model.

| What was set up | Where to find it again | What can happen without a person |
| --- | --- | --- |
| GitHub issue, pull request, commit or branch watch | Working in the list; the linked subject at the end of the chat | The agreed event wakes the agent. Some news ends the watch. |
| Runner watch | Working in the list; the watch line at the end of the chat | Wakes the agent once when the paired runner connects (or immediately if already online). |
| One-off schedule | Working when due within the hour; otherwise Scheduled | Once due, it can send a message to the agent and be over. |
| Repeating schedule | Scheduled and its chat | At the scheduled time the agent gets a message, or a script runs first. |
| Worker watch | Scheduled and a link to the Worker’s issues | The first failure, or its return after a pause, can wake the agent. |
| Portal | A named line under the conversation, and a panel tab on a roomy screen | Opening the app can restart the server, without a model request. |

These are not exclusive sections. A running or unread job can appear in the ordinary list as well as Scheduled. A question or failure can take precedence over a wait. The family’s place can be the result of a child’s work. A paused repeating schedule is still listed in Scheduled.

## The simple case

The agent opens a pull request, sets a watch and ends its turn. It is not spending the whole interval asking a model about the checks. In the chat, press the linked pull request to inspect it. Press the cross instead to stop waiting. A small notice with **Undo** appears; the row and line change immediately. If the owner undoes it, the agent is still subscribed. If a check has already failed and sent a message, ending the watch does not withdraw that message.

## The interaction, event by event

### Starting

A task or a reply can lead the agent to set up a watch, schedule or portal. The owner sees the tool step and, once the list has caught up, the result. The controls for the work of this particular agent are near the end of the chat, not a list of its children’s controls: a line each for what it waits for, its open apps, its repeating schedules and, last, the agents it started. An icon says which it is. A schedule that repeats shows its name and when it runs, on a phone only once it is open; one that failed or missed a run says so in amber below. It opens to its message, last and next run, and the buttons. An owner can ask for a change in words. There is no general schedule editor here.

- **GitHub.** Issue and pull request watches cover checks, comments, reviews and merging or closing. A commit or the head selected by a branch can report failures and completion; if there are no checks the watch ends after about 10 minutes. A link opens GitHub, not an editor for the watch.
- **Runner.** Wakes the agent once when a named paired runner connects, or straight away if already online.
- **Worker.** The link is to the Worker’s issues. It needs reporting enabled upstream. Absence of a wake is not evidence the failing path was visited again.
- **Schedule.** Press the time to see the message, any script, next time and latest result. “Every minute”, “Every 90 min”, “Every 2 h”, “Weekdays at 09:00” and “Mon, Thu at 09:00” are different schedules. Named-clock repetitions show the place when the reader’s time zone differs. A one-off uses the reader’s clock. A time that occurs twice runs at the first occurrence. A time skipped by the clock moves forward by the gap. A date is not necessarily a deadline for a response.
- **Command.** A long command that the agent left running, such as a test run, says what it does in the agent’s words, such as “Running the live tests”, or “Waiting for a command”. Press it for its time limit. The agent goes on as soon as it ends. The cross ends the command.
- **Portal.** Its name opens [the live app](portal-and-desktop.md); its cross closes the portal. An app is not an attachment saved in the conversation.

### Ending at once

Dismissing a schedule detail does not change the schedule. The cross for a watch or schedule, and the corresponding Stop in Scheduled, start one five-second Undo on this page. A second visit to the same control sees the held change too. Leaving the page in the background can shorten Undo. A portal’s Close is a separate, immediate action. Closing the **panel** only leaves the view.

### Becoming a run

A wake goes to the agent that registered it. It can start a run at rest or wait behind an existing run. It does not count as the owner answering an explicit question. A script’s standard output can wake the agent; empty success does not. A first failure can wake it, while repeated failures need not send the same news each time. The owner can ask for another run without waiting for the next time.

### While the agent works

News appears as an event, not a message attributed to the owner. GitHub news can link to the affected item. A script error can say “The script failed” or “The script ran out of time” with the full report behind it. A queued event is still news and ends in “· Queued”. If it was deliberately kept through Stop, the idle chat says “Waiting for the next message”. Stop does not start another run just to consume it.

### When it ends

A normal answer, failure or explicit question follows the [turn model](../foundations/turn-model.md). A quiet result need not create an unread answer. A repeated job can show these results independently of how its last model turn ended:

| Result | Meaning |
| --- | --- |
| “woke the agent” | A wake was sent. This is not a result from the agent. |
| “nothing to report” | The script found no news. |
| “the script failed” | It failed, exhausted its time or could not run. |
| “skipped, the agent was still busy” | The previous occurrence was still pending. |
| missed run | No result long after it was due. The page allows 30 minutes plus any script allowance before calling it missed. This is not the same as a skip. |

In a chat, tap the short GitHub watch name to read the full address. Tap the address to open it in another tab. With a mouse, hovering shows the address and clicking the name opens it directly. The × beside the name stops the watch.

[Scheduled](../list/places.md) lists the owner’s unarchived jobs, the families put off with Later and Worker watches: today as it goes, then what comes later, then what runs through the day or waits for a failure. GitHub watches and an agent’s short checks on its own work are not there: that thread is under Working in the list. An unnamed interval shorter than an hour is such a check while the run count multiplied by the interval is less than a day. This is a classification, not a promise that a check will finish at a given time.

A named job shows its name. An unnamed one shows its thread’s name and what its instructions begin with. The time is on the reader’s clock. The row says “Paused”, and in amber “Failed” or “Did not run” with the day; what any other run came to is inside. Open the job for its message and timing, script if any, counts where recorded, “Run now” and “End”. A repeating schedule can also be paused and resumed. “Running…” after a manual request waits for a newer result. There is no per-occurrence history in the page. Failure or a missed run can mark the job; a missed run can move a family into Needs you.

Source: `clients/pi-roam/shared/awaited.ts`, `clients/pi-roam/shared/whose-move.ts`, `clients/pi-roam/shared/schedule-label.ts`, `clients/pi-roam/shared/chat-model.ts` (`newsOf`), `web/sections.ts`, `web/scheduled-view.tsx`, `web/scheduled.ts`, `web/standing.tsx`, `web/endings.ts`, `web/waits.tsx`, `web/chat.tsx`.

## Landings and watches

A branch the agent committed to can be local, pushed without a pull request, in an open pull request, merged but awaiting release, or over. “Over” can include a closed pull request; it does not always mean shipped. A reported landing and news of checks have separate clocks. When GitHub reports a pull request closed or merged, an older “PR open” label disappears and a branch check is due immediately. An older response cannot bring it back. A later reopening can. Silence while the check runs does not mean the work reached the main branch or was released. A watch is a request to report events; a landing is progress of the branch. A branch not over and an active watch each prevent a quiet family being swept into the archive.

## Variants

| | Before | During |
| --- | --- | --- |
| Device | The same job can be found in the chat or Scheduled. | The chat uses a popover. In Scheduled the row itself opens, with a link to the agent. |
| State | Waiting is compatible with being idle. | A run, unread answer or outstanding decision can win the family mark. |
| Access | The owner controls waits. A member does not get all the same watch and landing data. | Prompt access is not permission to edit a schedule. |
| Kind | A child owns its own registrations. A portal needs a Cloudflare cloud sandbox (not a runner, E2B or Sailbox). | Another member of the family can have a separate wait for the same event. |
| Keys | Native links and named stop buttons; Escape can dismiss the detail. | `Z` undoes the newest held action, not always this watch. |

## Cancel and interrupt

| Event | Effect |
| --- | --- |
| Square Stop | Ends this run, not the subscription. An already sent wake can remain. |
| Family Stop or confirmed Archive | Ends future work below this point. Restore cannot recreate it. [Archive](archiving.md) offers a way to hide without ending. |
| New message, question, approval or another wake | Work is serialised by the agent. A wake supplies no approval and does not close an explicit ask. |
| Navigation, resize or keyboard | Dismisses local controls. The Worker does not need the page open. A cancelled touch is not a press. |
| Reload, lock or close | The page can send an outstanding Undo action early. On return the page reads what is still registered. |
| Sign-out, lost stream or network | A local view can lag. A rejected stop leaves a notice. The script or webhook can still run. |
| Other device, rename, move, parent action | The registration belongs to an agent ID, not the title or current project. A parent can end a child’s work. |

## Interactions and edge cases

- The alarm, script, model run, last answer and notification are separate.
- Looking at a schedule does not retroactively mark a missed occurrence successful.
- Neither an empty script result nor a delivered wake proves the outside service is healthy.
- Deleted jobs stop immediately and retry partial log cleanup from the job alarm.
