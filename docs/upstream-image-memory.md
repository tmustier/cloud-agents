# Draft upstream issue (not filed)

For `earendil-works/pi`. Seen with pi-durable 1.8.0, pi-ai 1.8.0 and agents 0.35.1. The same code is in pi-durable and pi-ai 1.11.0 (read, not run).

---

**Title:** A conversation with about 40 MB of images permanently crashes a Cloudflare Durable Object

**What happens**

`read` commits each image as base64 in its tool result entry. In a Durable Object (128 MB), once the images in a conversation reach roughly 35 to 45 MB of base64, the next model request goes over the memory limit. The run ends `interrupted` after its retries. Every later run reloads the same entries and fails in the same way, so the conversation cannot be recovered.

**To reproduce**

1. Host pi-durable in a Durable Object with `PiHarness`, and install `createCodingTools()`.
2. Have the agent `read` forty different 0.9 MB PNGs, six per step.
3. The object is reset after 30 to 36 images. Send another message: the run fails again.

Peak memory for one request over a stored transcript of 1.2 MB (base64) images, measured in Node 26 as heap plus external:

| Images | Peak | Live after GC |
| --- | --- | --- |
| 24 MB | 117 MB | 92 MB |
| 48 MB | 213 MB | 163 MB |
| 72 MB | 309 MB | 235 MB |

**Where the memory goes, from reading the code**

- `scanRange()` in `harness/context.js` loads entries 256 at a time, so the row text and the parsed entries of every image are in memory together. The range is then kept while the conversation is busy.
- pi-ai builds the whole request body as one string. For Anthropic message threads, `hashThreadPrefix()` also stringifies the whole conversation again.

`images.resize` limits and pi-images bound each image, not their total, so they delay this but do not prevent it.

**Suggestions**

1. Let a host store image data outside entries, with a reference in the entry that is resolved when the request is sent.
2. Limit scan pages by bytes as well as by count.
3. Let pi-ai stream image data into the request body, and hash an image's digest instead of its data.
4. Offer a per-request budget for total image bytes that tells the model what was left out.
5. When every attempt ended with the host stopping, say in `runFailure.detail` that memory is a likely cause.

**Workaround we use**

A `Storage` wrapper moves images to a separate table as entries are read, an `afterTool` hook does so for new results, and a provider wrapper passes a `fetch` that streams them into the body.
