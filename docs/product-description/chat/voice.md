# Voice: dictation, voice messages, live voice and Codex Live

Five ways to speak to an agent, plus reading answers aloud: **dictation** (turns speech into editable text in the box), **native voice messages** (records a WAV attachment for GPT-6.3 Astra), **live voice** (full-duplex speech-to-speech through the `pi-speech` container), **Codex Live** (a real-time voice call that delegates tasks to the agent), and **pull-to-talk** (pulling the `+` button to speak a new agent task).

See [composing.md](composing.md) for the message box around these controls, [sending.md](sending.md) for steering and queueing, and [global/settings.md](../global/settings.md) for Voice preferences.

## Summary

Only one feature owns the microphone at a time (`web/microphone-owner.ts`). Starting a new recording or call stops the previous one. Opening a modal dialog, hiding the composer controls or navigating away ends a recording; a live call can continue when switching browser tabs, and a Codex Live call started on the New thread screen hands off into the thread it starts.

| Path | How it starts | What it sends | Needs Send? |
| --- | --- | --- | --- |
| **Dictate message** | Microphone button (models other than Astra) | Editable text inserted at the caret | Yes |
| **Record voice message** | Microphone button (when model is GPT-6.3 Astra) | Uploaded WAV file chip (up to 25 MB / 8 min 40 sec) | Yes |
| **Live voice (`pi-speech`)** | Tap phone button in a thread | Transcribed turns posted as follow-ups (or steers while an approval waits) | No |
| **Codex Live** | Hold phone button 450 ms or Shift-click in a thread; tap phone button on New thread | Delegated tasks posted as steers; answers read back to the call | No |
| **Pull-to-talk** | Pull `+` left past 76 px and hold 500 ms | Transcribed task starts a new agent (or routes via `say` when "Any" project) | No |
| **Read answer aloud** | Speaker button under an answer | Speaks the answer locally | — |

Dictation and pull-to-talk spell the names of the owner's projects and threads, and the words they add under Settings → Voice, as they are written there (`src/dictation-names.ts`).

## The simple case

The owner opens a thread and taps the phone button. The browser asks for microphone access if needed, unlocks audio playback inside the tap gesture, and connects to a per-agent `pi-speech` room on the Worker. The bar above the box shows an animated orb, a status ("Connecting voice…", then "Listening"), a mute toggle and **End**.

The owner speaks: "Check why the nightly build failed." The status changes to "You’re speaking" and captions appear under **You**. After the configured silence pause, the transcribed words are sent to the agent. As the agent replies, its Markdown is stripped of code fences and tables and spoken sentence by sentence under **Agent** captions. Speaking over the agent—or tapping the orb, or saying "stop"—cuts playback immediately. Pressing **End** disconnects the room and returns the normal buttons.

## The interaction, event by event

### Live voice (`pi-speech`)

```mermaid
stateDiagram-v2
    [*] --> connecting : tap phone button
    connecting --> listening : room WebSocket open & mic live
    connecting --> error : mic denied, no mic, or speech container unavailable
    listening --> hearing : speech detected
    hearing --> working : silence pause completes turn; text sent to agent
    working --> preparing : agent reply text arrives for synthesis
    preparing --> speaking : synthesized audio plays
    speaking --> listening : playback finishes, orb tapped, barge-in or stop word
    listening --> paused : audio suspended or track muted
    paused --> listening : page returns or Enable sound tapped
    listening --> [*] : End, sign-out, or controls hidden
    speaking --> [*] : End
    error --> connecting : tap orb ("Try voice again")
```

**Starting.** Tapping the phone button in a thread starts a `SpeechSession` against the Worker's shared `Speech` Durable Object (`src/speech.ts`). The Durable Object boots the `pi-speech` container on demand (up to 30 s readiness timeout; unavailable in offline Workers without containers, returning 503). Each owner + agent pair gets a deterministic room name (`p2-ca-<hash>`). The page requests microphone capture (with noise suppression, mono, echo cancellation chosen by device list), acquires a screen wake lock when supported, and enables voice mode on the agent (`setVoiceMode(true, language)`), refreshing that TTL every 5 minutes while connected.

**Listening and sending.** Microphone audio is resampled to 16 kHz PCM and streamed over the room WebSocket. When the user pauses for the configured silence duration (default from Voice settings, 0.3–2.0 s), the completed utterance is sent to the agent: as a follow-up normally, or as a steer if a tool call is waiting for approval.

**Speaking and barge-in.** As streaming or committed assistant entries arrive, `SpeechChunker` (`web/voice/speech-text.ts`) splits Markdown into speakable sentences, skipping fenced code blocks and tables and replacing bare URLs with "a link". Up to 8 utterances stay in flight in the room at once. The page's `BargeInDetector` monitors playback and microphone energy so speaking over the agent interrupts speech without echoing the agent's own voice. Spoken stop phrases ("stop", "stop it", "be quiet", "quiet", "shut up", "cancel") cut speech and can abort the active run (run-only stop, never family stop). Tapping the orb while speaking or preparing also interrupts playback.

**Controls and preferences.** The bar shows captions (**You** and **Agent**), the phase orb, a status label (`Connecting voice…`, `Voice paused`, `Listening`, `You’re speaking`, `Working…`, `Preparing speech…`, `Speaking`, `Muted`, or an error), a mute/unmute button, and **End**. If the browser blocks autoplay, "Voice audio is blocked." appears with an **Enable sound** button. Voice choice (10 Supertonic voices: Female 1–5, Male 1–5), language (11 languages: English, German, French, Spanish, Italian, Portuguese, Dutch, Polish, Japanese, Korean, Chinese), speed (0.6×–1.6×) and pause duration (0.3–2.0 s) are stored in `localStorage` (`cloud-agents.voice-prefs`) and edited in Settings → Voice (`web/settings-voice.tsx`, `web/voice/prefs.ts`).

Source: `src/speech.ts`, `src/speech-protocol.ts`, `web/voice.tsx`, `web/voice/speech-session.ts`, `web/voice/barge-in.ts`, `web/voice/interruption.ts`, `web/voice/playback.ts`, `web/voice/speech-text.ts`, `web/voice/prefs.ts`.

### Dictation

Pressing the microphone button ("Dictate message") on any model other than GPT-6.3 Astra requests microphone access and shows "Waiting for microphone…", then "Recording" with **Cancel** and **Finish**. While speaking, interim words stream into a caption area above the bar if streaming transcription is available. Pressing **Finish** finalizes the transcript ("Transcribing…") and inserts the plain text at the caret in the message box; if streaming was unavailable, the recorded audio is sent as a WAV (up to 8 MB, `src/voice.ts`) for transcription. If no speech is detected, an error says "No speech detected. Try again." If the browser refuses the microphone, the notice says "Your browser didn’t let this page use the microphone. Press the microphone to be asked again, or allow it for this site in your browser’s settings." For half a second after a message went, a tap on the microphone or phone button does nothing: it is the second tap on Send, whose place they took (`web/message-box.tsx`).

**Recovery.** If transcription fails after audio was captured, or if the recording is interrupted (for example, by a modal or navigation), the audio is kept locally so the bar offers **Save recording** (downloads the WAV) and **Discard**.

Source: `web/voice.tsx`, `web/dictation.ts`, `web/record.ts`, `web/spoken.ts`, `src/voice.ts`.

### Native voice messages (GPT-6.3 Astra)

When the selected model is GPT-6.3 Astra (`AUDIO_MODEL`), the microphone button is labelled "Record voice message". Pressing it records raw audio without streaming transcription. Pressing **Finish** shows "Preparing audio…", encodes a WAV file, and inserts it as a file chip in the box.

- **Size limit:** recordings larger than 25 MB (8 min 40 sec) are rejected with "Voice messages can be up to 8 min 40 sec (25 MB). Save this recording and attach a shorter clip." and offered for download via **Save recording** / **Discard**.
- **Sending:** Send stays disabled until the WAV finishes uploading. Unlike ordinary file chips, the voice chip's filename is not inserted into the message text; if sent with no other words, the text becomes `"Listen to the attached voice message."`
- **Model mismatch:** switching the thread's model away from GPT-6.3 Astra while a voice recording chip is in the box blocks Send until the chip is removed or the model is switched back.

Source: `web/voice.tsx`, `web/record.ts`, `web/draft.ts` (`AUDIO_MODEL`, `toSend`), `src/audio.ts`.

### Codex Live calls

Holding the phone button for 450 ms (moving no more than 12 px) and letting go, or Shift-clicking it in a thread—or tapping the phone button on the New thread screen—starts a WebRTC call to OpenAI's Codex Live (`gpt-live-1.2-codex`, `src/voice.ts`). This requires an OpenAI Codex sign-in in Settings; without one, the Worker refuses with "Sign in to OpenAI Codex in Settings to use live voice."

- **During the call:** the bar shows a live microphone level meter (turning into "No mic sound" if no audio is detected for 5 s), status, **You** and **Codex** captions, an **Enable sound** prompt if playback is blocked, and **Hang up**.
- **Delegation and handoff:** Codex delegates tasks to the agent as steers, tagging each with an ID so `VoiceReplies` (`web/voice-replies.ts`) can relay progress and completed answers back into the call. A call started on the New thread screen outlives that screen and hands off into the new thread as soon as the agent opens; if the destination is missing or read-only, the call hangs up.
- **Ending:** pressing **Hang up**, navigating away from the thread (other than the New thread handoff), opening a modal dialog, or signing out ends the call.

Source: `src/voice.ts` (`liveCall`), `web/live-call.ts`, `web/voice-call.ts`, `web/voice-replies.ts`, `web/voice.tsx`.

### Pull-to-talk

Pulling the `+` button to the left past 76 px and holding it there for 500 ms wakes the cloud and starts listening (`web/pull-to-talk.tsx`). Pulling back inside 52 px before it arms cancels it. Releasing sends the transcribed words straight into starting a new agent in the current project (or routes them via `api.say` when no single project is selected). If nothing was heard, a notice says "No speech detected, so no agent was started." If starting fails after transcription, the spoken text stays in the list as “Not sent”, to [try again, edit or delete](../start/new-agent.md).

### Read answer aloud

Every completed agent answer has a "Read answer aloud" button (`web/read-aloud.tsx`). Pressing it speaks the answer using the browser's speech synthesis. Pressing "Stop reading" stops playback without stopping the agent.

## Variants

| Variant | Set before | Changed during |
| --- | --- | --- |
| Model | GPT-6.3 Astra switches the microphone button from dictation to native WAV recording. | Switching away from Astra with a recorded WAV chip in the box blocks Send. |
| Device & touch | On touch, typing a draft or having Stop visible hides the phone button. iOS Safari unlocks playback inside the tap gesture. | Resizing or hiding the composer stops microphone capture. |
| Offline / no containers | `pi-speech` returns 503 ("Voice requires the speech container, unavailable offline."). Dictation and Codex Live depend on their respective Worker endpoints. | Losing the network drops the room WebSocket or WebRTC connection. |
| Whose agent | Read-only shared agents have no composer and no voice controls. Prompt-shared agents have the composer. | Becoming read-only hides the controls and ends capture. |

## Cancel and interrupt

| Event | Dictation / WAV recording | Live voice / Codex Live |
| --- | --- | --- |
| Cancel / End / Hang up | Discards in-progress capture; leaves existing draft text intact. | Closes room WebSocket or WebRTC peer connection; does not run family Stop. |
| Spoken "stop" / orb tap | Not applicable. | Interrupts playback; in live voice a stop command can also abort the active run. |
| Open a modal dialog or hide controls | Stops capture; if audio was already captured, offers Save recording / Discard. | Ends the call (`web/microphone-owner.ts`). |
| Switch browser tabs | Stops recording when the tab hides. | Calls may continue in another tab; returning resumes AudioContext and wake lock. |
| Sign-out | Aborts capture immediately via `ownerSignal`. | Ends the session/call immediately. |
| Another voice control starts | Stops the previous microphone owner first. | Stops the previous microphone owner first. |

## Interactions with other systems

**Access and sharing.** Voice controls require prompt access. `pi-speech` rooms are scoped to the agent's owner and agent ID.

**What is kept, and where.** Voice preferences (voice, language, speed, pause) live in `localStorage` (`cloud-agents.voice-prefs`). Interrupted or failed recordings are held in page memory until saved or discarded. Uploaded WAV voice messages are stored in R2 like other attachments.

**Notifications and unread.** Active voice calls mark read state according to the thread view; live voice updates the agent's voice-mode flag so the agent knows it is being heard rather than only read.

## Edge cases

- **No microphone permission or no device:** reported inline as a status/error without sending anything.
- **Autoplay blocked:** both `pi-speech` and Codex Live surface an explicit **Enable sound** button instead of failing silently.
- **Echo and barge-in:** echo cancellation is selected based on available audio devices, and an echo-tail window prevents the agent's own tail audio from triggering false barge-in.
- **8 MB vs 25 MB:** Whisper dictation rejects WAV uploads over 8 MB; Astra native voice messages accept up to 25 MB (8 min 40 sec).
