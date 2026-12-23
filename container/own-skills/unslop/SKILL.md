---
name: unslop
description: Detect repetitive AI defaults for a domain and generate a reusable avoidance profile. Use when asked to "unslop", "de-slop", "remove AI patterns", "make less generic", generate an anti-slop profile, or analyze AI output patterns for any domain (writing, landing pages, emails, code, etc.).
---

# unslop

Find the defaults a model falls back on in a domain by looking at many of its outputs, then write an instruction file that makes future outputs less generic. Measure the patterns; don't guess them.

Child agents write the samples, so each starts without knowing what the others wrote. Do all of this in `/workspace/unslop-output/`.

1. **Prompts.** Write 50 diverse, realistic prompts for the domain to `prompts.json` (20 for a visual domain such as landing pages). Vary subject, audience, length and tone, as real people would ask. Never mention patterns, clichés or originality in them.
2. **Samples.** Start 10 child agents with `agent_start` (5 for a visual domain), each with an equal share of the prompts and the model the user wants profiled, or your own. Tell each: treat every prompt as a separate request from a different person; write each answer to its own file, named by the prompt's number (`07.md`, or a complete self-contained `07.html` for a visual domain); send them all back as one tar with `send_file`, giving its absolute path; and don't use skills. Don't say what the samples are for. Their replies wake you as they finish.
3. **Collect.** Save each tar with `read_file_ref`, using the fileId in the child's reply, and unpack it into `samples/`. Check that every prompt has an answer, and ask the child again for any that is missing.
4. **Screenshots**, for a visual domain: open each page with `agent-browser` and save a full-page screenshot to `screenshots/`. Look at all of them.
5. **Analysis.** Read every sample in full. Then count each pattern you noticed: search the samples for wording, and go through them one by one for what a search can't find, such as invented details or a repeated structure. Write to `analysis.md` how many samples have it, with two quoted examples. Leave out what is in fewer than a fifth of them (at least 3), and what any good example of the domain has, such as an email's greeting.
6. **Profile.** Write `skill.md`, the main deliverable: what to avoid, specific enough to check, most frequent first. Say what to avoid, not one new house style to use instead. A list of things to avoid can strip the writing bare, so say too that the substance and length the task needs must stay.
7. **Comparison.** Give one new prompt to two more child agents on the samples' model, one of them with the full text of `skill.md` in its task. Save both under `before-after/`. The second should have fewer of the counted patterns and still do its job as fully as the first. If it doesn't, revise the profile and try once more, then report what you got.

Upload `skill.md` and `analysis.md` with `send_file`, with no agent to notify, and tell the user the main patterns with their counts and what the comparison showed.

The method is from Matt Shumer's unslop (https://github.com/mshumer/unslop).
