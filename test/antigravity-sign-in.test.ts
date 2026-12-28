import type { AuthEvent, AuthPrompt } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vite-plus/test";
import {
  AntigravitySignIns,
  failureIn,
  finishSignIn,
  linkIn,
  modelsIn,
  signInMachine,
  signInToAntigravity,
  takeSignIn,
  usesAntigravity,
} from "../src/antigravity/sign-in.ts";
import { Logins } from "../src/logins.ts";
import { signIns } from "../src/models.ts";

const LINK =
  "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=1.apps.googleusercontent.com&state=abc";
const ASKS = `Open this URL in a browser to sign in with Google:\n\n  ${LINK}\n\nPaste the authorization code (or full callback URL) and press Enter:\n`;

function signIn(says: { start: string; finish: string }, code: string | Error = "4/0Acode ") {
  const ran: Array<{ script: string; env: Record<string, string> }> = [];
  const told: Array<AuthEvent> = [];
  const asked: Array<AuthPrompt> = [];
  const done = signInToAntigravity(
    async (script, env) => {
      ran.push({ script, env });
      return script === "finish" ? says.finish : says.start;
    },
    {
      notify: (event) => void told.push(event),
      prompt: async (prompt) => {
        asked.push(prompt);
        if (typeof code !== "string") {
          throw code;
        }
        return code;
      },
    },
    "finish",
  );
  return { done, ran, told, asked };
}

describe("signing in to Antigravity", () => {
  it("is offered beside the model providers, as a subscription", () => {
    expect(signIns().find(({ provider }) => provider === "antigravity")).toEqual({
      provider: "antigravity",
      name: "Google Antigravity",
      subscription: "Google AI plan, in Antigravity",
      takesKey: false,
    });
  });

  it("shows Google's link, gives the CLI the code and ends with the plan's models", async () => {
    const { done, ran, told, asked } = signIn({
      start: ASKS,
      finish: "OK\nGemini Neon (High)\nGemini Helium\n",
    });
    expect(await done).toBe("Gemini Neon (High)\nGemini Helium");
    expect(told.at(-1)).toEqual({ type: "auth_url", url: LINK });
    expect(asked).toHaveLength(1);
    expect(ran[1]).toEqual({ script: "finish", env: { AGY_CODE: "4/0Acode" } });
  });

  it("says why when the CLI gives no link, and asks for no code", async () => {
    const { done, asked } = signIn({
      start: "FAILED The Antigravity CLI could not be installed: curl: (6) no host",
      finish: "",
    });
    await expect(done).rejects.toThrow("could not be installed");
    expect(asked).toEqual([]);
  });

  it("says what Google or the CLI said about a code, in words a person can act on", async () => {
    const refused = signIn({
      start: ASKS,
      finish: 'FAILED Error: token exchange failed: oauth2: "invalid_grant" "Bad Request"',
    });
    await expect(refused.done).rejects.toThrow("Google did not take that code");
    const other = signIn({ start: ASKS, finish: "FAILED Error: no route to host" });
    await expect(other.done).rejects.toThrow(/^no route to host$/);
    const late = signIn({
      start: ASKS,
      finish: "FAILED Error: login timed out after 5m0s waiting for authorization code",
    });
    await expect(late.done).rejects.toThrow("waits five minutes for the code");
    const silent = signIn({ start: ASKS, finish: "" });
    await expect(silent.done).rejects.toThrow("did not sign in");
  });

  it("gives the CLI nothing when the person gives up", async () => {
    const { done, ran } = signIn({ start: ASKS, finish: "OK" }, new Error("Login cancelled"));
    await expect(done).rejects.toThrow("Login cancelled");
    expect(ran).toHaveLength(1);
  });

  it("asks the sandbox's own host past the proxy, which may lead to the owner's Mac", () => {
    for (const script of [finishSignIn("/ca", "own.host"), takeSignIn("/ca", "own.host")]) {
      const asks = script.split("\n").filter((line) => line.includes("https://own.host"));
      expect(asks).toHaveLength(1);
      expect(asks[0]).toContain("--noproxy '*'");
    }
  });

  it("reads a step's output", () => {
    expect(linkIn(ASKS)).toEqual({ url: LINK });
    expect(linkIn("something else\nError: no network\n")).toEqual({ error: "Error: no network" });
    expect(linkIn("")).toEqual({ error: "The Antigravity CLI gave no link." });
    expect(failureIn("OK\nGemini")).toBeUndefined();
    expect(modelsIn("OK\n")).toBeUndefined();
    expect(signInMachine("thomas")).toBe("antigravity-sign-in:thomas");
  });
});

async function settle(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  await promise;
}

/** One machine, which gives a link when the test says so and on which every finish stores the sign-in if it is awaited. */
function shared() {
  const turns = new AntigravitySignIns();
  const did: Array<string> = [];
  const links: Array<(said: string) => void> = [];
  const logins = new Logins((_provider, interaction) =>
    turns.run(
      "owner",
      interaction.signal,
      async () => {
        await signInToAntigravity(
          async (script) => {
            if (script === "finish") {
              did.push("finish");
              return turns.isAwaited("owner") ? "OK" : "FAILED The sign-in could not be stored.";
            }
            did.push("start");
            const link = Promise.withResolvers<string>();
            links.push(link.resolve);
            return link.promise;
          },
          interaction,
          "finish",
        );
      },
      async () => void did.push("clean"),
    ),
  );
  return { did, links, logins, turns };
}

describe("Antigravity sign-ins started while another runs", () => {
  it("stores the second one's sign-in, though the first ends in between", async () => {
    const { did, links, logins, turns } = shared();
    void logins.start("antigravity");
    await settle();
    const second = logins.start("antigravity");
    await settle();
    expect(did).toEqual(["start"]);
    links[0]?.("");
    await settle();
    expect(did).toEqual(["start", "clean", "start"]);
    links[1]?.(ASKS);
    const { id } = await second;
    expect(await logins.answer(id, "4/0Acode")).toMatchObject({ state: "done" });
    await settle();
    expect(did).toEqual(["start", "clean", "start", "finish", "clean"]);
    expect(turns.isAwaited("owner")).toBe(false);
  });

  it("lets the next one go on when one that waits for its code is cancelled", async () => {
    const { did, links, logins } = shared();
    const first = logins.start("antigravity");
    await settle();
    links[0]?.(ASKS);
    logins.cancel((await first).id);
    void logins.start("antigravity");
    await settle();
    expect(did).toEqual(["start", "clean", "start"]);
  });

  it("never starts one that was cancelled while it waited", async () => {
    const { did, links, logins } = shared();
    void logins.start("antigravity");
    await settle();
    void logins.start("antigravity");
    void logins.start("antigravity");
    await settle();
    links[0]?.(ASKS);
    await settle();
    expect(did).toEqual(["start", "clean", "start"]);
  });
});

describe("Antigravity sign-in delivery", () => {
  it("requires the owner's matching unarchived Antigravity sandbox", () => {
    const active = { owner: "owner", id: "agent", model: "antigravity/default" };
    expect(usesAntigravity("owner", "agent", active)).toBe(true);
    expect(usesAntigravity("owner", "agent", { ...active, target: "sandbox" })).toBe(true);
    expect(usesAntigravity("owner", "agent", undefined)).toBe(false);
    for (const change of [
      { owner: "other" },
      { id: "other" },
      { archivedAt: 0 },
      { target: "runner:a" },
      { target: "unknown" },
      { model: "antigravity/" },
      { model: "other/antigravity/default" },
      { model: "antigravity-other/default" },
    ]) {
      expect(usesAntigravity("owner", "agent", { ...active, ...change })).toBe(false);
    }
  });
});
