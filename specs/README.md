# Checks for races and recovery

`npm run test:state` runs the two finite models and the fast implementation checks together. `npm run check:specs` runs just the models. Both sets of checks also run in the hourly suite, via `check:specs` and `npm test`.

## What a pass means

`everystate` explores the reachable states in each model, including the progress properties in its `.cfg`. [The trace checker](../test/conform.ts) separately asks whether a sequence recorded by a test is possible under the same specification. An empty trace or a trace with an unmatched observation fails. This checks the actions and values the test observes, not every possible implementation run. A finite trace cannot prove eventual delivery.

- [SandboxLifecycle](SandboxLifecycle.tla) checks the one-minute idle limit, the five-minute allowance for background programs and the twenty-minute allowance after owner activity. An idle stop can be interrupted while saving. Once the machine is quiet, with time advancing, idle checks running and uploads returning, it eventually stops. [The Sandbox test](../test/sandbox.test.ts) observes deadlines, returned delays and whether the machine is running, including after reconstructing its object. It uses a fake container and bucket. CPU sampling, backup failures, restoration and simultaneous tools have direct checks in the same file. [The alarm driver test](../test/sandbox-rest.test.ts) checks a missing job and exhausted retries.
- [AgentOrchestration](AgentOrchestration.tla) covers one child, a replayed start, an optional steer, and a parent waiting for a signal or expecting a message. When the requests share one answer or one failed run, it covers both inputs once. A steer withdrawn before placement is separate. Progress assumes an enabled delivery eventually succeeds. [The reply test](../test/replies.test.ts) drops a request and an acknowledgement; [generated traces](../test/agent-replies.property.test.ts) vary both through every kind of settlement. `npm run test:offline -- -t 'child once through start replays'` adds six traces from the Worker with a stand-in model, crossing the two delivery modes with completion, cancellation and model failure.

## Orders checked directly

| What can arrive late or twice                                                     | Checks                                                                                          |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| A decision reached Pi but Control missed the acknowledgement                      | [Approval delivery](../test/approval-delivery.test.ts), using Pi tasks and the Worker route     |
| A connector returns two 401s while its login is being refreshed                   | [Egress and Control](../test/connector-refresh.test.ts), with a simulated provider              |
| Stop, a late watchdog verdict, or a repeated message                              | [Watchdog and Pi](../test/watchdog-stop.test.ts), [Worker](../test/offline.e2e.test.ts)         |
| A terminal reconnects across a deploy or as the old shell expires                 | [Terminal](../test/terminal.test.ts), including a real Linux PTY across two daemons             |
| An agent, Control and Sessions update in different orders                         | [Session queries](../test/session-queries.test.ts), including missing RPCs and CPU resets       |
| A runner reconnects before the old socket closes                                  | [Runner](../test/runner-bridge.test.ts), including delayed callbacks and long UTF-8 reasons     |
| A scheduled script, its output, the wake or a list update outlives its run        | [Schedules](../test/schedules.test.ts), [clock changes](../test/schedule.test.ts)               |
| Two people or two posts arrive in a new thread                                    | [Slack routing](../test/slack-bridge.test.ts), plus signed replay in the offline Worker         |
| A family moves while some members are archived, or a sign-in callback is repeated | [Reopened objects](../test/sharing-transitions.test.ts)                                         |
| A stream reconnects mid-page, or another device saves a draft                     | [History and live updates](../test/timeline.test.ts), [draft revisions](../test/drafts.test.ts) |

A lost acknowledgement is different from a lost signal. If Control records an approval decision but the Worker dies before signalling Pi, a retry or reopening the task can deliver it. Without either before the deadline, the task times out instead. The tool does not run, and a correction can go unheard.

The [Node fixture](../test/node-worker.ts) keeps SQLite and KV across object reconstruction, not across process restarts. It substitutes local calls for Cloudflare RPC. Offline tests use workerd; `npm run test:e2e` also exercises remote Workers, containers and storage. None of these guarantees that an external service which accepts a request and loses its response will deduplicate a retry.
