# Image-heavy agents died and could not recover (22 December 2026)

## Cause

An agent runs in a Durable Object, which has 128 MB of memory. Every image it read was stored as base64 inside its transcript. For each model request, pi-durable loaded the whole transcript and pi-ai built the whole request body, so the images were in memory several times over.

Once the images added up to roughly 35 to 45 MB of base64, the object went over its limit and was reset. pi-durable retried five times, reloading the same transcript each time, and then ended the run as `interrupted`. Every later message reloaded that transcript too, so the agent could never recover.

What matters is total image bytes, not the number of images.

## Evidence

**Cloudflare's metrics show the memory errors.** `durableObjectsPeriodicGroups` (GraphQL) recorded 59 exceeded-memory errors between 00:00 and 01:00 UTC, all on four agents:

| Agent | Outcome | Memory errors | Peak memory |
| --- | --- | --- | --- |
| `737507bd` | failed | 29 | 220 MB |
| `e0826cd9` | failed | 23 | 220 MB |
| `bc6c0db8` | failed | 5 | 238 MB |
| `371c81a9` | finished | 2 | 148 MB |

Memory is measured for the whole isolate, which agents can share, and it can pass 128 MB for a while before Cloudflare resets the object. Agents active in the same minute reported different amounts, so sharing was probably not a factor. Lightly used agents sit at 12 to 20 MB, so the code itself is not using much.

**The three resets in the captured log belong to a failed agent.** They are all on object `05fbea9c…`, which is `e0826cd9`.

**Total bytes separate the failed agents from the finished one.** I replayed each agent's commands in a local copy of its sandbox to rebuild the image files:

| Agent | Outcome | Images rebuilt | Total base64 |
| --- | --- | --- | --- |
| `bc6c0db8` | failed | 80 | 48.2 MB |
| `e0826cd9` | failed | 41 | 42.1 MB |
| `737507bd` | failed | 50 | 42.0 MB |
| `03ccf89e` | finished | 106 | 21.6 MB |

The finished agent mostly read JPEG crops; the failed ones mostly read PNG crops. The two other finished agents in the report were not replayed.

**It reproduces on a disposable Worker.** An agent reading 1.2 MB images, six at a time, died after 36 images (44 MB) and, in a second run, after 30 (37 MB). Both ended with the production message, and the first failed the same way when resumed. Cloudflare logged no memory error for the first run, so a missing log line does not rule memory out.

**Memory grows by about four to five times the images.** This is one request over a stored transcript of 1.2 MB images, measured in Node. "Live" is after garbage collection.

| Stored images | Before: peak (live) | After: peak (live) |
| --- | --- | --- |
| 24 MB | 117 MB (92) | 76 MB (32) |
| 48 MB | 213 MB (163) | 99 MB (39) |
| 72 MB | 309 MB (235) | 105 MB (31) |

Node's figures are a guide to the Worker's, not equal to them.

Of the other suspects, two agents sharing an isolate and the timeline stream are not needed: the reproduction had one agent and no stream open. Parallel reads add to the peak but are not the cause, since resuming fails with no reads at all.

## Fix

- **Images are stored outside the transcript** (`src/images.ts`), unchanged, in the agent's own SQLite. The transcript holds a short reference, and the image bytes are streamed into the request as it is sent.
- **Existing agents recover.** Transcript entries are read four at a time, and images still inside them are moved out on the way.
- **The model still sees its images, at full quality.** Nothing is shrunk. A request to Anthropic carries up to 90 MB of images, or 600 images (100 on models with a 200k context), and one to OpenAI as much since 30 December 2026; other providers get 16 MB or 100 images. Past that, the oldest half is replaced by notes. The 90 MB is set by Cloudflare, which limits each request from a Durable Object to 100 MiB; Anthropic takes 128 MB. Each note says whether the model had seen the image, and gives an id that the new `view_image` tool opens again, unchanged.
- **Reads run one at a time**, so parallel reads do not hold several images in memory.
- **Images that are too large are cropped, not shrunk.** `read` refuses images over 2000 pixels a side or 4.5 MB. The error now tells the agent to crop, because shrinking loses small handwriting.
- **The failure message names memory**: "Probably out of memory; …128 MB limit…". It says "probably" because Cloudflare does not tell the agent why it was stopped.

Two related problems in the workspace backup are fixed as well. The backup held the whole compressed workspace in memory, so a 200 MB one was never saved; it is now streamed. The mark for unsaved work was lost when the object was reset; it is now stored.

An earlier version of this fix kept only 8 to 16 MB of images in each request. It stayed alive, but the model lost sight of images too soon and disowned correct readings, so it was replaced by streaming.

### Update, 29 December 2026: previews and regions

`read` now fits oversized images on the machine holding the file, not in the Worker. It returns a single preview with the original and displayed dimensions, the factors mapping x and y back to the source, and a warning about small details. The `region` argument asks for original pixels instead. A region that goes outside the image or cannot fit as a lossless PNG gives an error rather than a smaller image. Animated files use their first frame for these operations. Ordinary reads that already fit are unchanged; `view_image` reopens the image as originally shown.

`src/read-image.py` runs in the sandbox or on the paired runner through the execution environment. It uses Pillow (installed in the sandbox, or available on a runner directly or from the local `uv` cache). The helper bounds encoded bytes using the model's base64 limit, and `src/images.ts` serialises preparation and bounds what it collects from the helper. No new sandbox image is needed.

## Alert

A Cloudflare monitor, "cloud-agents: agent out of memory", checks the Worker's logs every 5 minutes and sends an email. `scripts/alerts.sh <email>...` creates or updates it. It counts two things:

- Cloudflare's own "exceeded its memory limit" errors. These covered all three failed agents, but only 21 entries were logged for the 59 errors, and none for `371c81a9`.
- An `agent_out_of_memory` event, which the agent logs when a run fails because its host kept stopping. This covers resets that Cloudflare does not log.

Two temporary copies of the monitor, one matching the crashes above and one with the real monitor's timing, each sent an email 6 to 10 minutes after they were created.

An agent that is reset, recovers and is not logged by Cloudflare will not raise the alert. The metrics above do show it, but monitors cannot query them.

## Checks

- With the fix, the dead reproduction agent resumed and named all 48 image colours correctly. A new agent read 90 images (110 MB, over the request limit, which was 100 MB at the time), named all 90 correctly, and reopened two that had been left out.
- In production, six agents that each read 60 images (72 MB) peaked at 32 to 46 MB by Cloudflare's own measure, with no memory errors.
- `test/images.test.ts` fails with the fix disabled. The new end-to-end test, 60 images on a real Worker, fails on the old code and passes on the new.
- A 200 MB workspace backup was downloaded from R2 and its checksum matched.

## What remains

- The real genealogy jobs have not been rerun on the new code.
- The three failed agents have not been resumed. A message to one restores and reruns it.
- Files that existed only in a failed agent's sandbox may be gone; this fix cannot bring them back.
- Images moved out of an old transcript also stay in their original entries, so those agents use more storage. Stored images are never deleted.
- **Rolling back is not clean.** Older code would send the references as if they were images, so agents that read images after this change would fail until it is deployed again.
- Very long text transcripts are still loaded whole and could reach the same limit, though far later.
- Only Anthropic was tested live. The OpenAI and Google request formats are covered by unit tests that run the real provider code against a stub server.
- The underlying behaviour is in pi-durable and pi-ai, including their latest release (1.11). A draft issue is in [upstream-image-memory.md](upstream-image-memory.md); it has not been filed.
