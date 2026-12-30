# What reaches a model

[`agent-images.property.test.ts`](../../test/agent-images.property.test.ts) checks:

- After every batch of pictures the count and byte limits hold. The oldest picture still attached stays the same until a limit is crossed. The pictures marked as seen are exactly those carried in earlier requests under those limits.
- Pictures and recordings together fit the 90 MB media budget on Astra, including at most 70 MB of audio. A model without audio gets the same pictures as if the recordings had never arrived.
- A model keeps at least Pi’s default reserve and compacts by 500k tokens, except when the CLI manages its own context. The generator varies the window on both sides of the cutoff and reuses model names across providers.
- Pi compacts a generated conversation with parallel calls. The real Codex client serializes the remaining history for a different model. At the network boundary each call still has its result, the retained results are an intact suffix, and the supported media arrive as their original bytes, not storage references. The summary writer and network are stand-ins.

[`agent-images-storage.property.test.ts`](../../test/agent-images-storage.property.test.ts) checks the same request against a map of originals after saves, moving images to cold storage, warming them and reopening SQLite-backed storage. A short object read fails both streaming and warming. R2 is a stand-in that delivers ranges in pieces of varying size.

**What failed.** The old fitter allowed 90 MB of pictures plus 70 MB of recordings under a 100 MiB request limit. Also, cutting back to half could remove even the last picture when it alone took more than half. The generated cases caught both, and removing Codex’s audio conversion failed on one clip. Running the storage property against `ae145531^` caught a one-byte image that a short read let back into the cache.

These checks cover the media allowance, not the size of arbitrary text beside it, providers’ token counts or whether a live service grants a cache hit.
