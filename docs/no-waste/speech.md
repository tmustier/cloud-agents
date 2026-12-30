# Speech, last batch: where it stands

Work in progress on `waste/speech-again`, from main `e4b2ac7a`. Not ready to merge.

## Done

- `web/settings-voice.tsx`: a voice sample has one lifetime, from the tap to its last sound. Leaving Settings, `pagehide`, signing out, a refusal or its end aborts the request and closes its `AudioContext`.
- A test in `test/offline.e2e.test.ts`, "closes a failed voice sample…". On main it fails as it should: the context is `running` after a refused sample.

## Not working yet

With the change, that test fails earlier: it never sees "The server answered 503". When it gave up, the page still showed "Play a sample" and no error. Cause not established. One untested guess is that the press lands beside the button, as Settings still moves while its other parts load. No other checks were run on this branch.

## Missing

1. **The orb alone redraws.** `onLevel` in `web/voice/speech-session.ts` emits a whole `SpeechState`, so the composer renders about 59 times a second while the agent speaks. Measured with the CPU slowed six times, 900 agents and 600 entries: 471–550 ms of work a second. A trial that wrote the level to the orb directly: 324–403 ms and 0.2 renders a second.
2. **Speech ends when it ends.** `tts_error` after `tts_start` leaves the level loop running (about 530 ms/s, for as long as the call lasts) and scheduled sources playing. The loop also runs in gaps without audio (251 ms/s). Start it with the first audio, end it with the last.
3. **Queue, ids and closing from the upstream engine** (`pi-roam-voice` 0.2.0 at `528bc0ed`, MIT). The plan was: at most 8 sentences in the room and the rest waiting here, also while the socket opens; an id for each call plus an index, instead of `ca-0-1` again; only live ids may start, play or end; microphone frames of at most 16,000 bytes, where one second of barge-in sends 32,000 now. Of 50 sentences at once the server refused 17.

The barge-in reference (`ScriptProcessor`, 43 times a second) was to stay: its 420 ms of history matter for echo.
