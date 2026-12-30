# Third-party notices

The speech server code in this repository is under the [MIT licence](../LICENSE). The speech container image bakes in
the third-party models and software below, each of which keeps its own licence. Do not redistribute prebuilt container
images containing proprietary or restricted components without complying with every applicable licence below.

## Voice client and speech server code

Portions of `web/voice/` and `container-speech/` adapt `pi-roam-voice` (MIT License, © 2026 Mario Zechner).

## Supertonic 3: the voices

© Supertone Inc. The model, its voices and what is made from them are under the **BigScience Open RAIL-M License**
(18 August 2022), whole in [licenses/supertonic-3-OpenRAIL-M.txt](licenses/supertonic-3-OpenRAIL-M.txt). Taken from
[Supertone/supertonic-3](https://huggingface.co/Supertone/supertonic-3), commit `3cadd1ee6394adea1bd021217a0e650ede09a323`.

The container Dockerfile downloads these model files into the image at build time; at runtime, on fast processors, most
weights are rounded to 8 bits in memory only (no modified weights are written to disk or redistributed).

**Hosted / multi-user use:** Paragraphs 4–5 and Attachment A require downstream users to be bound by the use
restrictions and to receive notice that speech is machine-generated. Do not expose Supertonic TTS to third-party
workspace members unless you pass through the Open RAIL-M notice and restrictions.

## Parakeet TDT 0.6B v3: speech to text

"[Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)" by NVIDIA Corporation, licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Changed: converted
to the GGUF format and quantized to 8 bits by [handy-computer](https://huggingface.co/handy-computer) for
[transcribe.cpp](https://github.com/handy-computer/transcribe.cpp), from NVIDIA's commit `6d590f7`; taken from
[handy-computer/parakeet-tdt-0.6b-v3-gguf](https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf), commit
`d8d8c32cb2017c57e5307767343e97870f8a7f53`. It comes as it is, without warranties (section 5 of the licence).
NVIDIA does not endorse this plugin.

## Silero VAD 6.3: where speech begins and ends

© 2020-present Silero Team, MIT: [licenses/silero-vad-MIT.txt](licenses/silero-vad-MIT.txt). Its weights (from
[silero-vad](https://github.com/snakers4/silero-vad), tag `v6.3`), stored here as plain numbers, are inside the
executables (`speech/crates/server/assets/silero.bin`).

## Rust crates

Linked into the executables: [licenses/rust-crates.txt](licenses/rust-crates.txt), each with its licence.

## Text for the voices

How text is prepared for Supertonic and split into sentences follows Supertone's
[supertonic](https://github.com/supertone-inc/supertonic) (MIT, © 2025 Supertone Inc.).
