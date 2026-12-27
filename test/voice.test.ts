import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { liveCall, dictate } from "../src/voice.ts";
import { webRefusal } from "../src/web.ts";
import { chatGptSignIn } from "./chatgpt.ts";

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
