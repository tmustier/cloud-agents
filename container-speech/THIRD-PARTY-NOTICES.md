# Third-party notices

The plugin and its speech server are under the [MIT licence](../LICENSE). It covers none of what follows, which keeps its own
licences.

The plugin's own speech server (`bin/pi-speech-*`, source in `speech/`) uses the models and software below. The two
large models are not part of this package: the server downloads them from Hugging Face, unchanged, when somebody chooses
"On this machine". It converts them only in memory (most of the voice model to 8 bits, on processors fast at that).

## Supertonic 3: the voices

© Supertone Inc. The model, its voices and what is made from them are under the **BigScience Open RAIL-M License**
(18 August 2022), whole in [licenses/supertonic-3-OpenRAIL-M.txt](licenses/supertonic-3-OpenRAIL-M.txt). Taken from
[Supertone/supertonic-3](https://huggingface.co/Supertone/supertonic-3), commit `3cadd1ee6394adea1bd021217a0e650ede09a323`.

**Changed by this program, in memory only:** where the processor is fast at it, most of the model's numbers are rounded to
8 bits when it is loaded; elsewhere it is used at the precision it comes in. Its files stay as they were downloaded, and
no changed file is written or passed on. The rounded model is under the same licence and the same restrictions. Whoever
does pass a changed file on must say in it that it was changed (paragraph 4.c) and give this licence with it (4.b).

It may be used commercially and for free. **It is subject to the use restrictions of its paragraph 5 and Attachment A,
and whoever uses these voices, or passes the model on, must keep to them and pass them on.** In short, not: against the
law; to harm or exploit minors or others; to spread falsehoods meant to harm; to defame or harass; to imitate a person
without their consent; to discriminate; to decide automatically about somebody's rights; to give medical advice or
interpret medical results; for law enforcement, justice, immigration or asylum; and not to publish what it says without
saying that a machine made it. The licence's own words count, not this summary.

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
