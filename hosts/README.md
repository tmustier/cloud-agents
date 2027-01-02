# A host of our own (spike, not released)

[DESIGN.md](DESIGN.md) says what this is for and what any host must promise. This spike was written before it and meets only part: it is one server.

Runs the built server, unchanged, on plain Node. `node/ports.ts` is what a storage provider has to give; `disk.ts`, `s3.ts`, `postgres.ts` and `rivet.ts` are four of them, and `ports.test.ts` is the test each has to pass. `logged.ts` puts the server's synchronous SQLite on top of any of them: every commit becomes a numbered entry, and nothing is told to anybody before its entry is stored.

- `node/objects.ts`: one live object for each name, with its storage, alarm, sockets and calls.
- `node/names.ts`: Cloudflare's names for these, so that the server needs no change.
- `node/trials`: what was used to run the offline suite on each store, and to kill and replace servers at random moments. Their paths are those of the sandbox they were written in.

Not done: idle objects stay in memory, no containers, dictation or raw sockets, and large histories on Rivet need splitting.
