| ID | Verdict | Reason and evidence |
| --- | --- | --- |
| CLI-1 | fixed | `start` stops reading options at the task. `send` rejects known flags misplaced after the id, before contacting the Worker; `--` before the id makes them literal. `test/cli.test.ts`. |
| CLI-2 | fixed | `waitFor` writes unanswered results to stderr and sets exit 1. Checked `not_found` offline and `aborted` in `test/cli.test.ts`. |
| CLI-3 | fixed | After a running long poll, `waitFor` reports status changes to stderr and points to `approvals` when blocked. No streamed answer. |
| CLI-4 | fixed | `toCliAgentRecord` now retains `needsYou` for `moveOf`; saw “Needs you” on the second line of offline `ls`. No unread dot. |
| CLI-5 | fixed | `src/index.ts` GET agent adds fleet status, pending approval count, needs-you and archive fields to live `status` JSON. |
| CLI-6 | gone | `ff1fe04` made steer the default. `--queue` opts out. The receipt is still an operation id, not a busy indicator. |
| CLI-7 | kept | `Agent.status` reports the harness pending status, not delivery mode. Inferring it from “queued” would be wrong while approval blocks work. |
| CLI-8 | fixed | `USAGE` spells out destruction of schedules, watches, portals and sandbox. Stop retains this meaning at rest; `abort` does not do that. |
| CLI-9 | fixed | Help distinguishes interrupting the run, stopping the agent, and saving and stopping the sandbox. |
| CLI-10 | kept | `waitFor` and `log` print without a seen receipt. A pipe or script can consume output without a person reading it. |
| CLI-11 | fixed | `send <id> -` reads stdin, an empty message fails locally. Both cases tested in `test/cli.test.ts`. |
| CLI-12 | fixed | Control now returns a conflict to the shared decision route, which maps missing, stale or ambiguous calls to HTTP 409 rather than an internal error. Offline stale press and ambiguous-call tests. |
| CLI-13 | kept | `refuse` is an existing script command and matches Pi’s action. Slack’s “Don’t” is a button label, not a shell verb. |
| CLI-14 | kept | `answerApi` addresses full ids; abbreviated ids can collide, including across shared and archived agents. |
| CLI-15 | kept | `status` and several commands print JSON; others are tables or text. A stable general machine format would be a separate output contract. |
| CLI-16 | fixed | `send --request-id` reuses the message id. The failed POST tells the caller which id to use. Plain new invocations remain distinct. |
| CLI-17 | fixed | A broken connection or timeout in `waitFor` gets a second long poll; a refusal isn’t blindly repeated. |
| CLI-18 | fixed | An explicit CLI model is checked against `/models`. Offline `start --model bogus/model hi` refused locally with exit 1. |
| CLI-19 | fixed | `loadConfig` rejects a lone environment setting instead of silently falling back to another saved account. |
| CLI-20 | kept | HTTP errors still include method and path for diagnosis. Non-JSON failures now report the HTTP status and suggest checking URL and sign-in. |
| CLI-21 | kept | `stop --tree` remains explicit; `mv`, `share`, `archive` and `restore` describe family scope in help. Changing default stop scope could destroy more work. |
| CLI-22 | fixed | `cli/login.ts` checks the terminal before prompting; sign-ins needing no local answer can still run without one. |
| CLI-23 | fixed | `findProject` supplies the saved name to `mv`; `projects` handles singular. Counts still describe agents listed versus family members moved. |
| CLI-24 | duplicate | AR-4. Worker restoration by message concerns the addressed agent. `formatFleetTree` places a child at the root if its parent is absent; not a CLI-only choice. |
| CLI-25 | fixed | `test/cli.test.ts` exercises the real executable with stub responses for options, stdin, exact calls, history and unanswered exits. |
| CLI-26 | fixed | Identical calls (AP-11): `approvals` prints `prefix/agent/task`; both decision commands pass the agent and task to `readAskingCall`. |
| CLI-27 | fixed | `approvals --all` distinguishes expired, withdrawn and decided-but-undelivered calls. Mocked history test covers all three; withdrawal depends on the integrated Worker field. |
