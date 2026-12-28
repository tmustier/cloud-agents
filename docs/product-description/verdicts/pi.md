| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| PI-01 | fixed | `ArchiveSync` reverses Pi’s local Archive on a Worker 409. `clients/pi-roam/test/server.test.ts` confirms no stop request and a still-busy agent. |
| PI-02 | fixed | `cloud-sessions.ts` remove forgets the placement, not the Worker family. A still-listed agent can be rediscovered. |
| PI-03 | fixed | `start-where.tsx` disables Cloud until URL and token exist. Checked both states in Chrome and sent a successful turn after configuring. Revocation after setup is separate (PI-14). |
| PI-04 | fixed | `settled` gives a new session its own scratch folder; recent agent paths no longer assign an agent id. Explicit matches remain in `PlacementStore`. See `clients/pi-roam/test/cloud-sessions.test.ts`. |
| PI-05 | kept | Pi owns the transcript. `web.tsx` gets no end-in-view receipt; opening a session is insufficient evidence its answer was visible. |
| PI-06 | kept | `CloudMarks` marks placement, not Worker attention. Pi owns the row and Inbox. Adding a second inbox would be a new interface. |
| PI-07 | kept | `session-list.ts` skips unknown agents under two minutes to avoid duplicate adoption during repository startup; checks every minute. |
| PI-08 | kept | `follow` mirrors an external archive via Pi’s workspace API. Pi changes the active view; there is no plugin notice. |
| PI-09 | kept | `CloudMessage` renders committed entries, not Pi’s pending bubble. “Someone” and cancellation controls belong to the host. |
| PI-10 | kept | `Agent.start` stores the parent requester as author. A durable historical name is not supplied on that entry. |
| PI-11 | kept | `cloud-message.tsx` draws external text and files but not Pi’s native message toolbar. Copy and timestamp parity need host integration. |
| PI-12 | kept | `SessionList.open` creates peers in Pi’s workspace; mapping the family onto Pi places would change navigation and sharing. |
| PI-13 | kept | `look` syncs archive state, not names or pins. Pi pins and Worker pins have different lifetimes and effects. |
| PI-14 | fixed | `messages.ts` now says “Configured for” rather than claiming a live connection. Settings has `ErrorLine` for failed refreshes; no global outage banner. |
| PI-15 | kept | `choiceFor` maps to Pi’s available provider models. Pi cannot select a model absent from its own catalogue. |
| PI-16 | fixed | `approvals.tsx` gives each call its own `useAction`, reason, named controls and local deadline. `test/waits.test.tsx` holds one decision while refusing a second with the same key, checks error placement, and checks German, expired and read-only cards. It also checks the mail preview and that an id or incomplete draft has “Open the chat” instead of “Approve”. |
| PI-17 | kept | A session needs a Worker host before its first message for its socket and workspace. Deferring creation changes that contract. |
| PI-18 | kept | The plugin renders `cloud.message`, not all durable tool results. Native files, comparisons, maps and portals would need new Pi renderers. |
| PI-19 | fixed | `SessionList.look` reports a match error with its agent id and continues to later rows unless cancelled. |
| PI-20 | kept | `Control.pageList` throttles quiet checks to once a minute. Pi’s minute look can meet that interval. Changing the cadence affects all clients. |
| PI-21 | kept | Corrected the shared-agent claim in `docs/extending.md`. Several modules are consumed by the Worker or page, so deleting them as unused Pi code would break those clients. |
| PI-22 | kept | The Worker’s Pi session association is still singular. Multiple independent Pi installations need a routing identity, not last-writer guessing. |
| PI-23 | duplicate | PI-05: Pi’s local dot is not a Worker seen-through receipt. |
| PI-24 | kept | `ArchiveSection` restores before opening. Read-only archived history would require another presentation path. |
| PI-25 | kept | Pi stops the shared run. The harness withdraws pending messages according to `onAbort`; only Pi’s own draft is recoverable here. |
| PI-26 | kept | “Choose a repository…” opens Pi’s location browser. `cloudFiles` exposes repositories under owner folders rather than a new searchable list. |
| PI-27 | kept | `InCloud` resolves `agentOf` through the use capability. A viewer-only lookup would change the plugin’s permission contract. |
| PI-28 | kept | `pageAt` reads Pi’s change-location command. No equivalent supported start-location setter was found. |
| PI-29 | fixed | `watch-chips.tsx` offers Undo in the chip for five seconds. Pi’s Chrome test undoes one while another ends and checks that changing agent cancels the old timer. |
