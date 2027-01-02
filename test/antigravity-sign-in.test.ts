import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AuthEvent, AuthPrompt } from "@earendil-works/pi-ai";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
  END_SIGN_IN,
  failureIn,
  finishSignIn,
  linkIn,
  modelsIn,
  signInMachine,
  signInToAntigravity,
  SignInTickets,
  START_SIGN_IN,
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
      signsIn: true,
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

  it("keeps the sign-in open when an address without a code is pasted", async () => {
    const given: Array<string | undefined> = [];
    const logins = new Logins(async (_provider, interaction) => {
      await signInToAntigravity(
        async (script, env) => {
          given.push(env["AGY_CODE"]);
          return script === "finish" ? "OK\n" : ASKS;
        },
        interaction,
        "finish",
      );
    });
    const { id } = await logins.start("antigravity");
    expect(await logins.answer(id, LINK)).toMatchObject({
      state: "waiting",
      ask: { problem: expect.stringContaining("doesn’t contain a sign-in code") },
    });
    expect(given).toEqual([undefined]);
    const address = "https://antigravity.google/oauth-callback?code=4/0Acode&state=abc";
    expect(await logins.answer(id, address)).toMatchObject({ state: "done" });
    expect(given).toEqual([undefined, address]);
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
    expect(linkIn("")).toEqual({ error: "The Antigravity CLI didn’t return a sign-in link." });
    expect(failureIn("OK\nGemini")).toBeUndefined();
    expect(modelsIn("OK\n")).toBeUndefined();
    expect(signInMachine("thomas")).toBe("antigravity-sign-in:thomas");
  });
});

describe("which sign-in may store its files", () => {
  it("is the newest, whatever an older one does", () => {
    const tickets = new SignInTickets();
    const older = tickets.issue("owner");
    const newer = tickets.issue("owner");
    expect(tickets.allows("owner", older)).toBe(false);
    tickets.end("owner", older);
    expect(tickets.allows("owner", newer)).toBe(true);
    expect(tickets.allows("other", newer)).toBe(false);
    expect(tickets.allows("owner", "")).toBe(false);
    tickets.end("owner", newer);
    expect(tickets.allows("owner", newer)).toBe(false);
  });

  it("is none once it was cancelled", () => {
    const tickets = new SignInTickets();
    const cancel = new AbortController();
    const ticket = tickets.issue("owner", cancel.signal);
    expect(tickets.allows("owner", ticket)).toBe(true);
    cancel.abort();
    expect(tickets.allows("owner", ticket)).toBe(false);
  });

  it("ends a cancelled one that waits for its code", async () => {
    const logins = new Logins(async (_provider, interaction) => {
      await signInToAntigravity(async () => ASKS, interaction, "finish").finally(() =>
        ended.resolve(),
      );
    });
    const ended = Promise.withResolvers<void>();
    const { id } = await logins.start("antigravity");
    logins.cancel(id);
    await ended.promise;
  });
});

/**
 * Stands in for the CLI: gives a link, takes the code "good" and keeps it under its home. In the attempt "slow" it still
 * writes when it is told to end, and in "stubborn" it doesn't end.
 */
const CLI = `#!/bin/bash
kept="$HOME/.gemini/antigravity-cli/token"
case "$*$AGY_ATTEMPT" in
  "login --no-browserslow") trap 'sleep 0.5; mkdir -p "$HOME"; echo late >"$HOME/late"; exit' TERM ;;
  "login --no-browserstubborn") trap '' TERM; echo "${LINK}"; while :; do sleep 1; done ;;
esac
case "$*" in
  "login --no-browser") echo "${LINK}"; read -r code
    [ "$code" = good ] || { echo "Error: invalid_grant"; exit 1; }
    mkdir -p "$(dirname "$kept")"; echo "$HOME" >"$kept" ;;
  "login --status") [ -s "$kept" ] ;;
  models) echo Gemini ;;
esac
`;
/** Stands in for curl: the proxy is always up, the installer needs a moment, and what is put is kept by its ticket. */
const CURL = `#!/bin/bash
case "$*" in
  */ready) ;;
  *install.sh) echo 'echo in >>"$ROOT/installs"; sleep 0.5; cp "$ROOT/cli" "$ROOT/agy/agy"; chmod +x "$ROOT/agy/agy"' ;;
  *PUT*) while [ "$1" != -H ]; do shift; done; cat >"$ROOT/put-\${2#*: }" ;;
esac
`;

/** The states of the live processes in `group`; ended ones may stay as zombies. */
async function runningIn(group: string): Promise<Array<string>> {
  const { stdout } = await promisify(execFile)("ps", ["-eo", "pgid=,stat="]);
  return stdout.split("\n").flatMap((line) => {
    const [pgid, stat = ""] = line.trim().split(/\s+/);
    return pgid === group && !stat.startsWith("Z") ? [stat] : [];
  });
}

// flock and setsid are Linux's, as the machine is.
describe.skipIf(process.platform !== "linux")("two sign-ins on one machine", () => {
  const root = mkdtempSync(join(tmpdir(), "agy-sign-in-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "agy"));
  writeFileSync(join(root, "cli"), CLI);
  writeFileSync(join(root, "bin", "curl"), CURL, { mode: 0o755 });

  const run = async (attempt: string, script: string, code = ""): Promise<string> => {
    const here = script
      .replaceAll("/opt/agy", join(root, "agy"))
      .replaceAll("/run/", `${root}/`)
      .replaceAll("HOME=/root", `HOME=${root}`);
    const { stdout } = await promisify(execFile)("bash", ["-c", here], {
      env: {
        PATH: `${join(root, "bin")}:${process.env["PATH"]}`,
        ROOT: root,
        AGY_ATTEMPT: attempt,
        AGY_CODE: code,
      },
    });
    return stdout;
  };

  const groupOf = (attempt: string): string =>
    readFileSync(join(root, "antigravity-sign-in", attempt, "group"), "utf8").trim();

  it("go on side by side, and the end of one leaves the other", async () => {
    const started = await Promise.all([run("a", START_SIGN_IN), run("b", START_SIGN_IN)]);
    expect(started.map(linkIn)).toEqual([{ url: LINK }, { url: LINK }]);
    expect(readFileSync(join(root, "installs"), "utf8")).toBe("in\n");
    await run("a", END_SIGN_IN);
    expect(readdirSync(join(root, "antigravity-sign-in"))).toEqual(["b"]);
    const finish = finishSignIn("/ca", "own.host");
    expect(failureIn(await run("a", finish, "good"))).toContain("No sign-in was waiting");
    expect(modelsIn(await run("b", finish, "good"))).toBe("Gemini");
    expect(readdirSync(root).filter((name) => name.startsWith("put-"))).toEqual(["put-b"]);
    await run("b", END_SIGN_IN);
    expect(readdirSync(join(root, "antigravity-sign-in"))).toEqual([]);
  });

  it("say why Google refused a code, and leave nothing running", async () => {
    await run("c", START_SIGN_IN);
    const group = groupOf("c");
    expect(failureIn(await run("c", finishSignIn("/ca", "own.host"), "bad"))).toContain(
      "Google did not take that code",
    );
    await run("c", END_SIGN_IN);
    expect(await runningIn(group)).toEqual([]);
  });

  it.each(["slow", "stubborn"])(
    "are over once ended, also when the CLI is %s to end",
    async (attempt) => {
      await run(attempt, START_SIGN_IN);
      const group = groupOf(attempt);
      expect(await runningIn(group)).not.toEqual([]);
      await run(attempt, END_SIGN_IN);
      expect(await runningIn(group)).toEqual([]);
      expect(readdirSync(join(root, "antigravity-sign-in"))).toEqual([]);
    },
    20_000,
  );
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
