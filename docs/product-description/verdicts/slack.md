| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| S1 | fixed | `sharingAnswer` groups settled operations by answer, channel and thread. `test/replies.test.ts` checks joined steers and distinct answers. |
| S2 | fixed | `replyQueue` serialises overlapping stop and sync passes per Agent. Unanswered messages can still each get one reason. |
| S3 | fixed | First and subsequent deliveries use the same Slack timestamp id. Replayed a signed DM after the offline answer; transcript still contained one input and one answer. |
| S4 | kept | `pending_replies` routes answers to the requesting thread. Forwarding every later wake could disclose an unrelated private turn to a channel. |
| S5 | fixed | Unknown `!word` commands now get help, not an agent. Ordinary top-level messages still start a task; reply in the thread to continue. |
| S6 | fixed | `parseSlackEventPayload` recognises file shares including captionless ones. Dispatch explains no agent received them rather than silently dropping files or running only the caption. |
| S7 | kept | Channels use app mentions. Reading ordinary channel conversation would require changing Slack subscriptions and permissions. |
| S8 | kept | `!stop` means the whole agent and `--tree` includes descendants. Run-only interrupt remains in the CLI and page, not a new Slack command. |
| S9 | duplicate | AP-1: approval withdrawal on stop belongs to the shared lifecycle, not a Slack-specific transition. |
| S10 | fixed | `SlackCards` edits tracked DM and `!approvals` copies by agent, task and key. `test/slack-card-store.test.ts` covers decisions outside Slack, late posts, withdrawal during an edit, expiry, restart and a rate-limited copy. A stale press still answers beside the request (`isBeside`). |
| S11 | fixed | `approvalText` already marks an excerpt. `#notify` and `!approvals` now pass `agentPage` for the primary owner with a domain. Link and section size tested. |
| S12 | kept | `tellOwner` avoids a duplicate DM if a signed-in device took the push. `!status` shows approval state; `!approvals` retrieves cards privately. |
| S13 | fixed | `Agent.#reconcile` no longer promises details from `!status`. Dispatch uses `moveLine`, including failure activity when available. |
| S14 | fixed | `slackEscape` protects thread answers and decision errors from Slack mention syntax. Thread text remains Slack-formatted, not a full Markdown renderer. |
| S15 | fixed | `postSlackReply` ends permanent refusals and retries passing failures with the same `transientSlackError` classifier used for alerts. Partial delivery can still repeat an earlier chunk. |
| S16 | fixed | Dispatch checks the actual DM event type before looking up fleet or approval data. A channel gets instructions to DM instead. |
| S17 | kept | `handleSlackEvents` silently ignores unlinked people and other owners’ threads. Replying there could reveal a binding or account membership. |
| S18 | fixed | A signed reply to an offline missing-job alert started an unrelated agent before the fix. Now the bot explains how to start a task outside that thread. `#tellCloudflareJump` uses `#messageInSlack` with the investigator’s id. `test/offline.e2e.test.ts` checks the job reply, a fresh DM and a reply to an agent alert. |
| S19 | duplicate | G-3. `tellOwner` deliberately treats acceptance by a signed-in push service as delivery, not proof of reading. No device read receipt is available. |
| S20 | kept | A follow-up still has no reaction or intermediate post. Adding acknowledgement traffic to every turn would change the notification experience. |
| S21 | kept | `slack_threads` maps many threads to an agent. Showing those private destinations on a potentially shared page needs a separate access design. |
| S22 | kept | `!status` now reports whose move and archive state. Generic stop counts, unbound-thread wording and CLI-only linking remain. The local reserved `owner` id refused linking; a test member worked. |
| S23 | fixed | New: an old Slack question button could wake an archived agent. `answerFromSlack` checks the same archive state as the page. Offline signed press returned 200 before the fix, 409 after it and 200 once restored. |
