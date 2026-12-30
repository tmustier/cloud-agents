# Other ways into an agent

Run `npm test -- test/clients- test/dom/clients- test/desktop test/dom/desktop test/voice-` for these checks. The files below end in `.property.test.ts`.

## Commands and runners

- `test/clients-cli*` runs the CLI against a stand-in Worker, a temporary home and terminal streams. It checks the destination of 44 writes, options, task words, retry IDs, waits, approvals, saved sign-ins, hidden prompts and piped secrets. `stop --dry-run --tree a` used to stop the tree; an unanswered card prompt could hang, and a hidden login answer was visible. The tests also catch the old flag parsing and partial login fallback (`5c02c8db`) and losing a second repository (`e7183ac6`).
- A runner's saved token belongs to the Worker that registered it, even if the configuration changes while waiting. Previously a URL override could send the token elsewhere, and `Laptop` couldn't find the pairing saved as `laptop`. `test/clients-runner*` checks backoff, child lifetimes, network boundaries, upload framing and flow control. A late close or DNS result could affect a replacement, a broken input pipe could kill the daemon and a truncated download could leave the sender waiting for credit.
- `test/clients-shell` checks terminal bytes and cleanup through resizes, errors, exit and a socket stuck closing (`20c2100a`). An early resize was lost, a repeated `live` doubled each key and bad JSON escaped the terminal cleanup.

## Pi and Slack

- `test/clients-pi-*` compares Pi's SQLite sessions, listings and polls with the agents they show, including busy archive rollback across a late poll (`a6d9b558`). It caught an extra reverse lookup under the old ID, incomplete approval cards and a relay that stripped an initial U+FEFF.
- `test/clients-slack*` sends signed events through the Worker. The first eligible task claims its thread; replay goes to the same agent and call. A DM and a channel post at the same timestamp could lose one message. The tests also check private lists stay out of channels, temporary posting errors retry, and every copy of an approval gets its own call's verdict after restarts.

## Desktop, voice and page diagnostics

- `test/desktop` and `test/dom/desktop-session` follow the picture, focus and input through zoom, drag, paste, autofill and reconnection. Two taps sent three clicks, leaving the trackpad could keep a button down, and a gesture could cross connections.
- `test/voice-*` checks ordered speech and call handover, recording, framing, byte limits and playback. Earlier text could be skipped after failure or overtaken by a new partial. Code and tables leaked into speech, 20 ms at 44.1 kHz could give 319 instead of 320 samples, and a corrupt WAV signature passed after ASCII decoding dropped the high bit.
- `test/clients-recorder` and `test/dom/clients-recorder` follow page diagnostics from capture to SQLite. Recordings omit typed words, named resources and arbitrary exception text. Even while the recorder loads, only the latest switch setting takes effect. An offline batch belongs to one sign-in; replay after 100 other batches used to duplicate events. A failed post could sit forever without another action, and a full queue could undercount dropped events. Switching away repeatedly used to start new uploads while earlier ones were stalled. One limit now covers all outstanding uploads, even after their batches leave the queue. The tests check timeouts, late responses, idle retries, storage failures, and that a tap or keystroke doesn't synchronously read layout or storage. They distinguish a press from its neighbour and a stuck keyboard from one still closing.

The network, browser geometry, media devices and clocks are simulated where the order matters. These checks cannot establish phone latency, speech quality, live service compatibility, atomic delivery across lost Slack acknowledgements, or recovery from simultaneous writes to the same local store. Diagnostic queues are bounded; they are not a lossless history.
