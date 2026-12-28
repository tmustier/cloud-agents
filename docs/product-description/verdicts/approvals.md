# Approvals and next steps

| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| AP-1 | fixed | The Worker withdraws pending calls as soon as their Pi tool task closes. Offline: abort a parked tool, then stop a second one; neither leaves a card or a count. See `Agent.#report`, `Control.withdrawApprovals`. |
| AP-2 | fixed | A decision on a withdrawn call gets 409; a signal that missed its task cannot claim delivery. `test/approvals.test.ts`, `test/offline.e2e.test.ts`, `test/approval-delivery.test.ts`. |
| AP-3 | fixed | The page, Control and the harness use agent, task and argument key. The regression stops an email, starts the same one again and presses the first button; only the second remains live. |
| AP-4 | duplicate | AP-1. The stopped task no longer has a card. Archive after stopping it succeeds in the offline regression. |
| AP-5 | fixed | A message behind an approval says “Queued until you approve or decline”. To actually change the call use the card’s “Or say what to change” field, not the composer (`web/chat.tsx`, `web/approvals.tsx`). |
| AP-6 | gone | The new card sends a reason as a refusal and changes its button to “Send back with this change” while editing. Integrated from `4bc2d41`. |
| AP-7 | kept | The list has its own scrolling area and long bodies fold, but multiple complete request cards can still take the first screen. Hiding pending decisions would need a different way to discover them. |
| AP-8 | kept | On a phone other calls are still in the list, not over this chat. Back counts news, not just approvals. A second set of cards would obscure the current task. |
| AP-9 | fixed | `Chat` asks for fresh list data when the parked calls change and after Stop. A network round trip remains; the five-second poll is not the only path. |
| AP-10 | fixed | An exact stale decision now explains that the call was decided, stopped or expired, without printing the key. `approvalToDecide` and the 409 test. |
| AP-11 | duplicate | CLI-26. Prefix/agent/task disambiguates identical calls, also covered by the real executable with stub responses. |
| AP-12 | gone | `askView` now presents recipients, subject, body, attachments, draft link and warnings for mail, and the purpose of a typed secret. Unknown connector operations can still expose their own field names. |
| AP-13 | fixed | The deadline stays next to the buttons. Long list bodies expand and fold via “Read all of it” and “Show less”; chat opens the whole body (`ApprovalCard`). |
| AP-14 | fixed | Open the finished tool in chat: the owner’s decision and local time, expiry or withdrawal are read by result task. A refusal reason stays in the result. Repeated requests and reused provider IDs have their own receipts. The offline Worker test refuses and then allows identical arguments; the client test exercises reuse and a clipped history boundary. |
| AP-15 | fixed | `ApprovalAlertJobs` wakes Control after a transient first delivery failure. A restarted offline Worker retried the pending call once, not its stopped neighbour. A decision, withdrawal, deadline, acceptance or unavailable route ends retries. No extra reminders. |
| AP-16 | duplicate | G-3. Acceptance by a signed-in device suppresses the Slack fallback. `!approvals` can retrieve the requests separately. |
| AP-17 | duplicate | S11 covers marked excerpts and links, S10 covers preservation after refusal and retiring copies across interfaces. A stale press cannot approve a replacement (AP-2). |
| AP-18 | fixed | The owner’s card links to the first placed prompt from each writer on this run if another member took part, not to a follow-up still queued. Members see who can decide, without the owner’s buttons. The shared-writer Worker test follows the link at 402 px, checks “Asked by” on both Slack copies and their replacements, then checks revocation. Unrecorded older writer attribution isn’t guessed. |
| AP-19 | kept | Cards ask the concrete question and use “Approve” and “Don’t”; Slack, CLI, Pi and stored history still use different verbs. Kept existing client vocabulary. |
| AP-20 | fixed | New: two presses of the same approval could race delivery and mark an executed call withdrawn. Agent records delivery in order and retries use the first stored reason. Offline simultaneous-press test. |
| AP-21 | fixed | New: pending and retryable calls used the recent-history limit. Control now reads those two sets without a history cutoff. The history view still returns the latest 100. |
| NS-1 | gone | Ship and Review no longer appear. Replies can arrive later but no longer replace either command. |
| NS-2 | kept | A send arrow distinguishes immediate Yes/No from text suggestions. Explicit questions, edits and Archive still have distinct effects and undo periods (`NextSteps`, `Questions`). |
| NS-3 | fixed | The header and next-step Archive share `useAskArchive`, consequences and Undo. After a reply nothing that sends is substituted under the same finger (`NextSteps`). |
| NS-4 | gone | The list has no reply buttons. The chat alone offers suggested replies for the matching, visible end (`settledEntry`, `repliesAt`). |
| NS-5 | gone | No Ship suggestion based on branch state. A person can still ask the agent to ship. |
| NS-6 | gone | No armed Ship state or delayed button swap. |
| NS-7 | gone | No one-press Review command. The generic suggestions edit rather than send, except Yes and No. |
| NS-8 | gone | No named Next action to truncate. Suggestions wrap at phone width (PD-2). |
| NS-9 | kept | Typing still hides next steps to leave room for the draft. Clearing it brings them back. This is not loss of the draft or of an explicit question. |
| NS-10 | gone | Neither action exists after Stop or failure. Retry and the composer are separate. |
| NS-11 | gone | The two commands are gone; suggested replies require a current stream with no pending work (`web/settled.ts`). |
| NS-12 | fixed | New: writing the exact words of an option erased the editor. `Questions` keeps the mode separate from the text. Replayed in Chrome and the offline suite. |
| NS-13 | fixed | New: a previous group selection could be submitted behind an empty written answer. Only visible answers count; see `anAnswerIsWhatYouSee` and the grouped-answer regression. |
| NS-14 | fixed | New: numbered shortcuts did not reach their question. The visible hints and “Something else…” now match the active keyboard actions (`web/questions.tsx`, shortcut test). |
| NS-15 | fixed | New: a replacement with changed effects could inherit a stale answer. `readAsks` changes identity, `settle` rejects mixed or duplicate sets and the Agent serializes concurrent submissions. Unit and offline regressions. |
| NS-16 | fixed | New, code review: the judge could use its earlier copy of the questions even after Skip. `#judgeRun` rereads the remaining questions before storing the outcome. Ordinary Skip covered offline, exact late-judge ordering not forced. |
