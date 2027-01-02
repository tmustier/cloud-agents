import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { MAX_OWN_NAMES, namesInTitles, namesPrompt, ownNames } from "../src/dictation-names.ts";
import { liveCall, dictate } from "../src/voice.ts";
import { webRefusal } from "../src/web.ts";
import { chatGptSignIn } from "./chatgpt.ts";
import { fc } from "./property.ts";

const origin = "https://agents.example";
const wave = "RIFF....WAVE" + "\0".repeat(40);
function recording(body: string, size = body.length) {
  return new Request(origin, {
    method: "POST",
    body,
    headers: { "content-length": String(size), "content-type": "audio/wav" },
  });
}

describe("voice", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it.each(["transcribe", "call"])("requires a same-origin POST to %s", (route) => {
    const url = new URL(`/voice/${route}`, origin);
    expect(
      webRefusal(new Request(url, { method: "POST", headers: { origin } }), url),
    ).toBeUndefined();
    expect(webRefusal(new Request(url, { method: "POST" }), url)).toBeDefined();
    expect(webRefusal(new Request(url), url)).toBeDefined();
  });
  it("sends a recording for transcription, returning only the words", async () => {
    const recognize = vi.fn(async () => "  Book a table.\n");
    const result = await dictate(recording(wave), recognize);
    expect(recognize).toHaveBeenCalledWith(btoa(wave));
    expect(await result.text()).toBe("Book a table.");
    expect(result.headers.get("cache-control")).toBe("no-store");
  });
  it("rejects invalid recordings and silence", async () => {
    const recognize = vi.fn(async () => " ");
    expect((await dictate(recording(wave, 9_000_000), recognize)).status).toBe(413);
    expect((await dictate(recording("x".repeat(50)), recognize)).status).toBe(400);
    expect(recognize).not.toHaveBeenCalled();
    expect((await dictate(recording(wave), recognize)).status).toBe(422);
  });
  it("sets up a WebRTC call with the caller's login and returns only the SDP", async () => {
    const credential = await chatGptSignIn().read("openai-codex");
    const token = async () => (credential?.type === "oauth" ? credential.access : undefined);
    const send = vi.fn(
      async () => new Response("v=0\r\nanswer", { headers: { "set-cookie": "upstream" } }),
    );
    vi.stubGlobal("fetch", send);
    expect((await liveCall({}, token)).status).toBe(400);
    expect((await liveCall("v=0", async () => undefined)).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
    const result = await liveCall("v=0\r\noffer", token);
    expect(send).toHaveBeenCalledWith(
      expect.stringMatching(/^https:\/\/chatgpt\.com\/backend-api\/codex\/realtime\/calls/),
      expect.objectContaining({
        redirect: "manual",
        headers: expect.objectContaining({
          "chatgpt-account-id": "account-1",
          authorization: `Bearer ${await token()}`,
        }),
      }),
    );
    expect(await result.text()).toBe("v=0\r\nanswer");
    expect(result.headers.has("set-cookie")).toBe(false);
    send.mockResolvedValue(Response.redirect("https://other.example", 307));
    const redirect = await liveCall("v=0", token);
    expect(redirect.status).toBe(502);
    expect(redirect.headers.has("location")).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
    send.mockResolvedValue(new Response("private upstream failure", { status: 500 }));
    expect(await (await liveCall("v=0", token)).text()).not.toContain("private");
  });
});

describe("names for dictation", () => {
  it("come from where a title has capitals that a sentence doesn't", () => {
    expect(
      namesInTitles([
        "Byron Bay travel planning",
        "Best spots in Byron Bay",
        "Hotel refund email to Raes",
        "Public Service Opportunities",
        "Learn from Lucas Meijer's work",
        "iPhone keyboard covers the box",
        "Fixing the email form",
      ]),
    ).toEqual(["Byron Bay", "Raes", "Lucas Meijer", "iPhone"]);
  });

  it("put the owner's own last, where Whisper reads them for sure, and each once", () => {
    expect(
      namesPrompt(
        ["agy", "Byron bay"],
        ["garden"],
        ["Best spots in Byron Bay", "Trip to Raes next month"],
      ),
    ).toBe("Raes, garden, Byron bay, agy.");
    expect(namesPrompt([], [], ["Fix the form"])).toBeUndefined();
  });

  it("keep every name of the owner's within what a prompt holds", async () => {
    await fc.assert(
      fc.property(
        fc.string({ maxLength: MAX_OWN_NAMES }),
        fc.array(fc.string({ maxLength: 60 }), { maxLength: 60 }),
        fc.array(fc.lorem({ maxCount: 6 })),
        (text, projects, titles) => {
          const own = ownNames(text);
          const prompt = namesPrompt(own, projects, titles) ?? "";
          expect(prompt.length).toBeLessThanOrEqual(600);
          for (const name of own) {
            expect(prompt.toLowerCase()).toContain(name.toLowerCase());
          }
          expect(ownNames(own.join(", "))).toEqual(own);
        },
      ),
    );
  });
});
