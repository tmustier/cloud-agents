# Watches, schedules, portal and Desktop

| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| W-1 | fixed | Ending a chat watch or schedule now uses the same five-second Undo as Scheduled (`useEndings`, `HeldPresses`). Verified the schedule is still there after Undo. Portal Close is separate. |
| W-2 | gone | A finite wait is represented in Waiting or Later, recurring work in Scheduled. A stronger need can take precedence (`moveOf`, `sectionOf`). |
| W-3 | gone | The old three-day quiet rule does not hide watched families. `quietFamilies` excludes watches and schedules from the seven-day sweep. |
| W-4 | left | The current result appears in schedule details and Scheduled; trouble has a mark and a missed run can put a family in Needs you. No durable, per-occurrence history is shown in the chat. |
| W-5 | fixed | A pending wake carries its source through the timeline. The chat uses `Wake` rather than the owner’s speech bubble. `test/timeline.test.ts`. |
| W-6 | fixed | `newsOf` summarises a script failure or timeout without the internal schedule id. The full report can still be opened. Other free-form wake text can still start with the author’s words. |
| W-7 | gone | One-off waits can say “Waiting until …” (`Awaited`). A schedule’s detail opens with the message; the compact date is not the only description. |
| W-8 | duplicate | AR-1. The sheet warns before ending work. Undo avoids the request; Restore is not Undo. |
| W-9 | fixed | The chat no longer treats landing as permission to silently cancel other work. All Archive paths go through `useAskArchive`, even when the family is eligible for a next step. |
| W-10 | gone | No Ship button to reappear. |
| W-11 | left | A member’s projection can omit watches and landings. The chat does not grant owner controls to restore parity: links and scripts can be private (`forMember`). |
| W-12 | fixed | `416cce3`: GitHub pull request closure or merge invalidates the contradictory landing and schedules an immediate check rather than waiting for the normal poll. `src/landing.ts` uses GitHub times and checks the branch and previous result before writing. `test/github-watch.test.ts` and `test/landing.test.ts` cover merge payloads, repository and PR matching, lagging GitHub responses, out-of-order reads, reopening, restart and release status. No live webhook was sent. |
| W-13 | gone | Family-level `signOf` and `isAwaiting` look at descendants. The old columns for the head’s eye and calendar are gone. Specific waits are in the relevant chat. |
| W-14 | fixed | A retained non-person input now says “Waiting for the next message” at rest, not “Queued” on a nonexistent run. Stop does not immediately restart work. Ordinary messages are withdrawn instead (SH-6). |
| W-15 | left | Ending future occurrences does not recall one already sent. Retracting news after delivery would change the meaning of Stop and risk losing genuine events. |
| W-16 | left | Below 1200 px a panel still replaces the chat. Preserving readable width is intentional. Its back button now takes the named destination (W-18). |
| W-17 | left | Desktop focus still gives the remote session the keys. Kept browser and remote keyboard handling separate; focus transfer is not explained onscreen. |
| W-18 | fixed | Panel Back now uses `backTo` for this agent’s chat, including a sequence of different panels (`web/panel.tsx`, `web/hooks.ts`). |
| W-19 | fixed | An unavailable address gets a named panel and a way back rather than nothing. A missing list row cannot supply a live portal URL (`Chat`, `Portal`). |
| W-20 | fixed | Distinct copy for shared access, no matching portal and an error from opening one. No assertion that the agent closed it (`web/portal.tsx`). |
| W-21 | fixed | An unsigned frame says “Sign in to this portal again.” The direct link can renew the session. Portal unit tests check the note rather than blaming browser storage. |
| W-22 | fixed | Unavailable, archived, shared and runner desktops no longer mount a retrying viewer. Checked the archived link on a narrow preview. |
| W-23 | left | An eligible visit can still wake the machine. Starting or reconnecting a viewer is not a record of sandbox lifetime; no always-on cost/status display was added. |
| W-24 | left | The desktop is a shared session. Two pointers or an exclusive-control protocol would alter collaboration, not simply fix a label. |
| W-25 | left | Phone gestures do not expose every desktop input. Full trackpad or modifier controls remain a product choice; real-device parity is unverified. |
| W-26 | left | The Desktop action toggles its panel. Portal discovery still relies on the links in the conversation or the address, not a new header control. |
| W-27 | left | Watch and schedule still have multiple kinds. The page distinguishes particular events and persistent work without renaming the tools other clients use. |
| W-28 | gone | An explicit open question survives a wake. A guessed question has its own `stillOpen` judgment. `asked.before`, `quietOutcome`, `withOpenQuestion`, `test/outcome.test.ts`. |
| W-29 | fixed | An unconfigured portal address on the page now has a readable explanation and return link; the API can still return JSON. See `src/web.ts`, `src/index.ts`, `test/portals.test.ts`. |
| W-30 | gone | `awaitedBy`, `moveOf` and `sectionOf` share the finite-wait distinction. Old eye and calendar columns no longer duplicate the winning family mark. |
