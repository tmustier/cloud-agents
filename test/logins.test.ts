import type { AuthInteraction } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vite-plus/test";
import { isModelSignIn, Logins, whyOf } from "../src/logins.ts";

const WAYS = {
  type: "select" as const,
  message: "How?",
  options: [
    { id: "browser", label: "Browser" },
    { id: "copy_code", label: "Copy code" },
  ],
  default: "browser",
};

/** As pi-ai signs in to Claude: a way is chosen, a link is shown, and the code it leads to is asked for. */
async function byCode({ prompt, notify }: AuthInteraction): Promise<void> {
  const way = await prompt(WAYS);
  notify({ type: "auth_url", url: `https://provider.example/${way}` });
  const code = await prompt({ type: "manual_code", message: "Paste the code", placeholder: "c#s" });
  notify({ type: "progress", message: "Exchanging" });
  if (code !== "right") {
    throw new Error("The provider refused the code");
  }
}

describe("a sign-in on the page", () => {
  it("picks the way that needs no browser here, shows the link and asks for the code", async () => {
    const kept: Array<string> = [];
    const logins = new Logins(async (provider, interaction) => {
      await byCode(interaction);
      kept.push(provider);
      return {
        provider,
        name: "Anthropic",
        signsIn: true,
        takesKey: true,
        signedIn: { provider, type: "oauth", updatedAt: 123 },
      };
    });
    const first = await logins.start("anthropic");
    expect(first).toMatchObject({
      provider: "anthropic",
      state: "waiting",
      open: { url: "https://provider.example/copy_code" },
      ask: { message: "Paste the code", placeholder: "c#s", secret: false },
      takesLink: true,
    });
    expect(logins.step(first.id)).toEqual(first);
    const last = await logins.answer(first.id, "right");
    expect(last).toMatchObject({ state: "done", note: "Exchanging" });
    expect(last?.state).toBe("done");
    if (last?.state === "done") {
      expect(last.row?.signedIn).toEqual({ provider: "anthropic", type: "oauth", updatedAt: 123 });
      const stored = logins.step(first.id);
      expect(stored).toEqual(last);
      expect("ask" in last).toBe(false);
      expect("open" in last).toBe(false);
    }
    expect(kept).toEqual(["anthropic"]);
  });

  it("takes another way when asked, and says why a sign-in failed", async () => {
    const logins = new Logins((_provider, interaction) => byCode(interaction));
    const first = await logins.start("anthropic", "browser");
    expect(first.state).toBe("waiting");
    if (first.state === "waiting") {
      expect(first.open?.url).toBe("https://provider.example/browser");
    }
    const failed = await logins.answer(first.id, "wrong");
    expect(failed).toMatchObject({
      state: "failed",
      error: "The provider refused the code",
    });
    expect(failed !== undefined && "open" in failed).toBe(false);
    expect(failed !== undefined && "ask" in failed).toBe(false);
  });

  it("says that a code is the only way where the provider offers no other", async () => {
    const logins = new Logins(async (_provider, { notify }) => {
      notify({
        type: "device_code",
        userCode: "AB-12",
        verificationUri: "https://p.example/d",
        verificationUriComplete: "https://p.example/d?code=AB-12",
      });
      await new Promise(() => {});
    });
    const first = await logins.start("xai");
    expect(first.state).toBe("waiting");
    if (first.state === "waiting") {
      expect(first.code).toEqual({ url: "https://p.example/d?code=AB-12", text: "AB-12" });
      expect(first.takesLink).toBeUndefined();
    }
    logins.cancel(first.id);
  });

  it("asks for a key and what goes with it, when asked to", async () => {
    const kept: Array<unknown> = [];
    const logins = new Logins(async (_provider, { prompt }, type) => {
      const key = await prompt({ type: "secret", message: "Enter the key" });
      const where = await prompt({ type: "text", message: "Domain (blank for example.com)" });
      kept.push({ type, key, where });
    });
    const first = await logins.start("gateway", "api_key");
    expect(first.state).toBe("waiting");
    if (first.state === "waiting") {
      expect(first.ask).toEqual({ message: "Enter the key", secret: true });
    }
    const second = await logins.answer(first.id, "k-1");
    expect(second?.state).toBe("waiting");
    if (second?.state === "waiting") {
      expect(second.ask).toEqual({
        message: "Domain (blank for example.com)",
        secret: false,
        isOptional: true,
      });
    }
    expect(await logins.answer(first.id, "")).toMatchObject({ state: "done" });
    expect(kept).toEqual([{ type: "api_key", key: "k-1", where: "" }]);
  });

  it("says in a line what the provider refused", () => {
    const quoted =
      'Token exchange request failed. url=https://p.example/token; details=Error: HTTP request failed. status=400; body={"error": "invalid_grant", "error_description": "Invalid \'code\' in request."}; stack=Error: HTTP\n    at postJson (file:///x.js:1:1)';
    expect(whyOf(new Error(quoted))).toBe("The provider said: Invalid 'code' in request.");
    expect(whyOf(new Error(`Device flow timed out\n    at poll (x.js)`))).toBe(
      "Device flow timed out",
    );
    expect(whyOf(new Error("x".repeat(1000)))).toHaveLength(300);
  });

  it("shows a code to type and goes on by itself once the provider knows the person", async () => {
    const approved = Promise.withResolvers<void>();
    const logins = new Logins(async (_provider, { prompt, notify }) => {
      await prompt({ ...WAYS, options: [...WAYS.options, { id: "device_code", label: "Code" }] });
      notify({ type: "device_code", userCode: "AB-12", verificationUri: "https://p.example/d" });
      await approved.promise;
    });
    const first = await logins.start("openai-codex");
    expect(first).toMatchObject({
      state: "waiting",
      code: { url: "https://p.example/d", text: "AB-12" },
    });
    if (first.state === "waiting") {
      expect(first.ask).toBeUndefined();
    }
    approved.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(logins.step(first.id)?.state).toBe("done");
  });

  it("asks the person when no way is known to work without a browser", async () => {
    const chosen: Array<string> = [];
    const logins = new Logins(async (_provider, { prompt }) => {
      chosen.push(
        await prompt({
          type: "select",
          message: "Which account?",
          options: [
            { id: "work", label: "Work" },
            { id: "home", label: "Home" },
          ],
        }),
      );
    });
    const first = await logins.start("other");
    expect(first.state).toBe("waiting");
    if (first.state === "waiting") {
      expect(first.ask?.options).toEqual([
        { id: "work", label: "Work" },
        { id: "home", label: "Home" },
      ]);
    }
    expect((await logins.answer(first.id, "home"))?.state).toBe("done");
    expect(chosen).toEqual(["home"]);
  });

  it("ends a sign-in that is cancelled, begun again or too old, and knows no other", async () => {
    let now = 0;
    const ended: Array<string> = [];
    const logins = new Logins(
      async (provider, interaction) => {
        interaction.signal?.addEventListener("abort", () => ended.push(provider));
        await byCode(interaction);
      },
      () => now,
    );
    const first = await logins.start("anthropic");
    expect(logins.cancel(first.id)).toBe(true);
    expect(logins.step(first.id)).toBeUndefined();
    expect(await logins.answer(first.id, "right")).toBeUndefined();
    expect(logins.cancel("unknown")).toBe(false);
    const second = await logins.start("openrouter");
    const third = await logins.start("openrouter");
    expect(logins.step(second.id)).toBeUndefined();
    now = 21 * 60 * 1000;
    expect(logins.step(third.id)).toBeUndefined();
    expect(ended).toEqual(["anthropic", "openrouter", "openrouter"]);
  });

  const OPENROUTER = "http://127.0.0.1:53211/oauth/callback/x";

  /** As pi-ai signs in to OpenRouter: it listens on its own machine, or takes the address that was to lead there. */
  async function byReturn({ prompt, notify }: AuthInteraction): Promise<void> {
    notify({ type: "progress", message: `Listening on ${OPENROUTER}` });
    notify({
      type: "auth_url",
      url: `https://openrouter.ai/auth?${new URLSearchParams({ callback_url: OPENROUTER, code_challenge: "c" })}`,
    });
    const pasted = await prompt({
      type: "manual_code",
      message: "Paste the redirect URL",
      placeholder: OPENROUTER,
    });
    const code = URL.canParse(pasted) ? new URL(pasted).searchParams.get("code") : pasted;
    if (code !== "right") {
      throw new Error(code === null ? "Missing authorization code" : `Refused ${code}`);
    }
  }

  const WAY_BACK = { url: "https://agents.example/connectors/callback", isOver: true };

  it("has OpenRouter lead back here, so that there is no code to paste", async () => {
    const logins = new Logins((_provider, interaction) => byReturn(interaction));
    const begin = async () => {
      const first = await logins.start("openrouter", undefined, WAY_BACK);
      if (first.state !== "waiting" || first.open === undefined) {
        throw new Error("The sign-in shows no link");
      }
      expect(first).toMatchObject({ comesBack: true });
      expect(first.ask).toBeUndefined();
      expect(first.note).toBeUndefined();
      const link = new URL(first.open.url);
      expect(link.searchParams.get("callback_url")).toBe(WAY_BACK.url);
      expect(link.searchParams.get("code_challenge")).toBe("c");
      return { id: first.id, state: link.searchParams.get("state") ?? "" };
    };
    const good = await begin();
    const params = new URLSearchParams({ state: good.state, code: "right" });
    expect(isModelSignIn(params)).toBe(true);
    expect(
      await logins.cameBack(new URLSearchParams({ state: "model-x", code: "right" })),
    ).toBeUndefined();
    expect(logins.step(good.id)?.state).toBe("waiting");
    expect(await logins.cameBack(params)).toMatchObject({ step: { state: "done" }, isOver: true });
    expect(logins.step(good.id)?.state).toBe("done");

    const refused = await begin();
    const wrong = new URLSearchParams({ state: refused.state, code: "wrong" });
    expect((await logins.cameBack(wrong))?.step).toMatchObject({ error: "Refused [hidden]" });

    const denied = await begin();
    const no = new URLSearchParams({ state: denied.state, error: "access_denied" });
    expect((await logins.cameBack(no))?.step).toMatchObject({ error: "access_denied" });

    const ended = await begin();
    logins.cancel(ended.id);
    expect(
      await logins.cameBack(new URLSearchParams({ state: ended.state, code: "right" })),
    ).toBeUndefined();
  });

  it("keeps a sign-in open when the address pasted has no code in it", async () => {
    const logins = new Logins((_provider, interaction) => byReturn(interaction));
    const first = await logins.start("openai");
    const link = first.state === "waiting" ? (first.open?.url ?? "") : "";
    for (const pasted of [link, `${link}&code=true`, "https://openrouter.ai/keys", OPENROUTER]) {
      const step = await logins.answer(first.id, pasted);
      expect(step).toMatchObject({
        state: "waiting",
        ask: {
          placeholder: OPENROUTER,
          problem: expect.stringContaining("http://127.0.0.1:53211"),
        },
      });
    }
    expect(await logins.answer(first.id, `${OPENROUTER}?code=right`)).toMatchObject({
      state: "done",
    });

    const claude = new Logins((_provider, interaction) => byCode(interaction));
    const asked = await claude.start("anthropic");
    expect(await claude.answer(asked.id, "https://provider.example/copy_code")).toMatchObject({
      state: "waiting",
      ask: { problem: expect.stringContaining("Paste the code shown") },
    });
    expect((await claude.answer(asked.id, "right"))?.state).toBe("done");
  });

  it("ignores late waiting notifications after reaching a terminal state", async () => {
    let lateNotify: AuthInteraction["notify"] | undefined;
    const logins = new Logins(async (_provider, interaction) => {
      lateNotify = interaction.notify;
      interaction.notify({ type: "auth_url", url: "https://provider.example/auth" });
      return {
        provider: "anthropic",
        name: "Anthropic",
        signsIn: true,
        takesKey: true,
        signedIn: { provider: "anthropic", type: "oauth", updatedAt: 1 },
      };
    });
    const done = await logins.start("anthropic");
    expect(done.state).toBe("done");
    expect("open" in done).toBe(false);
    lateNotify?.({ type: "auth_url", url: "https://late.example/auth" });
    lateNotify?.({ type: "progress", message: "late note" });
    expect(logins.step(done.id)).toEqual(done);
  });
});
