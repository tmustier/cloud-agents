# Interrupts

Compared [December 26](../raw/interrupts.md) with `6d1dcc7` on 30 December, by running each recipe again in the offline Worker (answers slowed with “slowly”) and the preview with `PREVIEW_SLOW_MS=800`, in Chrome at 1440×900 and 390×844. Most entries repeated a finding another list already owned; the ID it shares is named. “Left” includes findings with a remaining product choice.

| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| IN-1 | gone | NS-1. Ship and Review no longer exist, and “Next” is not among the next steps. Sent to Rain alerts on the slow preview: nothing that sends took another button’s place. |
| IN-2 | gone | H-4, and the sheet was rebuilt. Opened More at 390 px during a 700-word answer and waited for the end: every row kept its place (project 513, model 563, levels 618, cost 731); “Compact” appeared in the empty end of the context row. |
| IN-3 | gone | AP-1. Stopped an agent parked on `superhuman__send_email` with the square: the card went, the row was at rest, `GET /approvals` was empty and archive succeeded. |
| IN-4 | gone | AP-2. No card is left to press after a stop. |
| IN-5 | left | Mostly SE-2 and SE-16. With one owner in two tabs, each with a message waiting, Stop in one tab still puts both messages in that tab’s box. But both tabs now show “Run: Stopped by owner” and a “Withdrawn · owner” row for each message, with its text, so nothing is lost or unexplained. Returning each message only to the device that wrote it would need messages to carry their device. Kept: the owner’s own words return to where they pressed Stop. |
| IN-6 | gone | Started an agent on the slow preview and opened Lisbon fares 0.3 s later: the page stayed there. Archived from the bar, opened another chat and typed for 9 s: the page stayed, with Undo offered. `web/new-agent.tsx`, `useAskArchive`. |
| IN-7 | gone | TR-17. Froze `workerd` for 70 s: “Slow connection · Last updated 11:18” in the list after 10 s, “The server didn’t answer in time” after 40 s, “Reconnecting…” above the box after the stream’s timeout. |
| IN-8 | left | TR-17. Killed the server mid-answer: one “Can’t reach the server · Last updated” in the list and one “Can’t reach the server · Showing the saved thread” above the box, in the calm style, not three red lines. “Working…” and the square still show under a chat that says it is saved. Wording, not a fault. |
| IN-9 | gone | A message sent while the server was down showed as waiting, went out by itself when the server was back and left no notice behind (`web/outbox.ts`). SE-14 keeps the notice of a send that was refused. |
| IN-10 | fixed | New. An answer the model was still writing when the Worker restarted is stored with stop reason `aborted`. The timeline now marks it `cut`, and the page writes “Cut off before it was finished” under it, also inside a folded turn. Killed the offline server 9 s into a 45 s answer and restarted: the cut answer (2,330 characters) sits in “Worked for 42 seconds” above the whole one (12,406). The run still starts over; one answer is not made of two. `src/timeline-view.ts`, `clients/pi-roam/shared/chat-model.ts`, `web/chat-rows.tsx`; `test/timeline.test.ts`, `clients/pi-roam/shared/test/chat-model.test.ts`. |
| IN-11 | gone | TR-1. “Run: Stopped by owner” stands right under the cut answer, so the line of IN-10 is left out there. |
| IN-12 | left | A reader scrolled up still gets no sign in the chat that the run ended: at 390 px the square goes and nothing else changes; “Scroll to the end” looks the same with or without something new. The title bar says “Done” on a wide page. A cue on the button is a design choice. |
| IN-13 | left | (a) gone, TR-9: reloaded an unread 500-word answer while scrolled up; it reopened at the start of the answer and stayed unread. (b) and (c) kept, G-7: a run that ends behind the open sheet, or in a tab shown again, is read at once. A visible page is still taken for a reader. |
| IN-14 | gone | CO-1, CO-11. Two tabs on Tide tables in the preview: the untouched box took the other tab’s draft within 5 s without being reopened; a box with its own text kept it. |
| IN-15 | gone | SE-6. The square stays beside Send while the box holds text. |
| IN-16 | gone | A schedule fired while a draft was in the box: the draft stayed, the square appeared beside Send and the name’s line read “Working”. The question it was answering is still replaced by the new run’s outcome (pilot, stale answers). |
| IN-17 | gone | L11. The state filters no longer exist. |
| IN-18 | gone | PD-10. Sheet open at 390, widened, narrowed: closed. |
| IN-19 | gone | Reloaded a chat parked on an approval and logged every frame: the first frame with any content had the square and the card. |
| IN-20 | left | Changed on purpose. A sign-out now replaces the page with “You’re signed out. Sign in” (`SignedOutPage`); it reloads by itself only if nobody was writing. Typed, signed out in the same second, pressed “Sign in”: the words were back in the box. With the box gone there is little reason left not to reload after writing too, but nothing is lost. |
| IN-21 | left | The square stops this agent only, as [interrupts](../cross-cutting/interrupts.md) now says, and the chat shows “1 agent · 1 working” under “Run: Stopped by owner”. The child finished 25 s later and its answer reached nobody: the `agent_start` call that waited for it was stopped with the parent. L18 covers what a report may wake. |
| IN-22 | gone | AP-9. Not run again by itself; no card or count outlived its call in the IN-3 run. |
| IN-25 | gone | L24. |
| IN-26 | gone | SE-7. Stop has its own place before the voice controls. |
| IN-27 | gone | “Next *name*” is no longer offered. |

| IN-28 | left | New, seen on 30 December. An open chat keeps the place in the list it had when it was opened (`hold` in `clients/pi-roam/shared/agent-groups.ts`). After Stop, the header said “Done” and the Worker `idle` while the row stayed under the heading “Working 1” for as long as the chat was open (watched for 45 s). It is not IN-25: the row is not late, it is held. The rule predates headings that name a state; whether a held row may contradict its heading is a product choice. |

IN-23 and IN-24 were never used.

Not run again: a failed run, a watch, push, Slack, a real sandbox and a real phone, as on the 26th. The pictures for this change are from Chrome, not from the iPhone simulator.
