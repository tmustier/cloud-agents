# Comparing the three sandbox providers

Settings → Sandbox → Random assignment takes an end date and time in your local timezone. It starts off. Start the trial once both provider keys are set; use **End trial now** to stop early. Existing agents keep their machines. The chosen default applies again when the trial ends.

Only new, automatically assigned sandboxes enter the draw. An explicit pick (including `agent_start.sandboxProvider`) wins. Runners, Chrome profiles, network routes and Antigravity starts are excluded. A task mentioning a browser, a built-in skill or a preview also stays out. During the trial, each eligible agent has a one-in-three chance at each provider; retries keep the first draw. A later Cloudflare-only request on a randomized remote machine waits for current tool calls, saves the workspace and starts fresh on Cloudflare. Running processes do not move. The agent stays there, including after the trial ends.

The owner can also `PUT /sandbox-provider/trial` with `{ "until": <Unix milliseconds> }` or `{ "until": null }`. `GET /sandbox-provider` includes `trialUntil` while scheduled. The agent's `sandboxTrial` field keeps the original draw; `sandboxProvider` is where it runs. In `sandbox_events`, `assigned` records the first draw, `fallback` the move, and `details.trialArm` and `details.provider` distinguish the two on every event.

Run from a checkout with the owner's `cloud-agents config` login, or set both `CLOUD_AGENTS_URL` and `CLOUD_AGENTS_TOKEN`. Use the same window for all three groups:

```sh
node scripts/sandbox-trial.ts 2026-12-30T12:00:00Z 2026-12-31T12:00:00Z
```

Replace those example dates with the trial start and cutoff (ISO with timezone or Unix milliseconds). The start is inclusive and the cutoff exclusive. Use whole minutes for Sailbox. Omit the cutoff to use the last completed minute. The report includes trial agents created during this window only, and activity up to the cutoff. E2B reports completed runs at pause or kill and by default retains seven days of events. The script reads `GET /sandbox-provider/trial/report` and prints UTC dates. For a final comparison rerun the same window after the provider meters and transcripts catch up.

- **Assignment:** Each randomized agent stays in its original group, even after a switch. Its later costs, waits, failures and tests count there too. This compares the experience of being assigned to each provider, including recovery, not the performance of just the surviving machines. Switched counts agents, fallbacks count events.
- **Cost:** Sum the group's reported sandbox USD and divide by the sum of active turn hours in the window. Overlapping turns of one agent count once; unfinished turns can appear later. Two agents working for half an hour each contribute one hour, even in parallel. Idle machine time can cost money but adds no active hours. This is neither a machine-hour price nor model spend. A partial dollar amount is just the known subtotal. Missing or incomplete meters, stale transcripts and zero hours suppress the rate. An agent with no sandbox activity need not have a meter.
- **Wait:** Each timed `started` event contributes once. First start means first successful launch in the agent's history, not first seen in this window. A memory wake resumes a paused machine; other restarts include disk restores. Ready includes setup measured from the same launch; don't add it to start time. Untimed events aren't zero-second waits. An absent group has no samples.
- **Failures:** Compare the number of affected agents with the group size. Also inspect the provider and stage. Setup can fail after a successful launch. Events can straddle the cutoff, so subtracting ready from attempts does not count failures.
- **Test speed:** Compare the same command across groups. Only successful runs contribute to timings; failed runs are counted separately. These are foreground Bash tool durations for recognized npm commands, not whole agent sessions or controlled benchmarks. Arguments are stripped, so `npm test` can include targeted tests as well as full suites. Background jobs and most compound commands are excluded. Different projects, caches and repeated runs by one agent can skew them.

`n` counts timed observations. The p50 and p90 are the first sorted observations reaching 50% and 90% respectively. Check sample sizes before interpreting differences: at fewer than ten samples the p90 is the slowest observation.
