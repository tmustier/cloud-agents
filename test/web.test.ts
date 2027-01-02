import { parse } from "@earendil-works/elanor-markdown/core";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vite-plus/test";
import { accessEmail, accessSettings, signedInUntil } from "../src/access.ts";
import { parsePatch } from "../clients/pi-roam/shared/patch-model.ts";
import { toSend } from "../web/draft.ts";
import { lineWords, placeOf } from "../web/line-comment.ts";
import { revealed } from "../web/reveal.ts";
import { activeRunners, sandboxChoice } from "../web/sandbox-choice.ts";
import { assetAnswer, webRefusal, webRequest } from "../src/web.ts";

const SETTINGS = {
  teamDomain: "team.cloudflareaccess.com",
  audience: "the-app",
  emails: new Set(["ada@example.com"]),
};

const ours = await generateKeyPair("RS256");
const theirs = await generateKeyPair("RS256");
const keys = createLocalJWKSet({
  keys: [{ ...(await exportJWK(ours.publicKey)), kid: "k1", alg: "RS256" }],
});

type Claims = { email?: string; issuer?: string; audience?: string; expires?: string };

async function requestWith(
  { email = "ada@example.com", issuer, audience, expires = "1h" }: Claims,
  key = ours.privateKey,
): Promise<Request> {
  const token = await new SignJWT({ email })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(issuer ?? `https://${SETTINGS.teamDomain}`)
    .setAudience(audience ?? SETTINGS.audience)
    .setIssuedAt()
    .setExpirationTime(expires)
    .sign(key);
  return new Request("https://agents.example/", { headers: { "cf-access-jwt-assertion": token } });
}

describe("the page's login", () => {
  it("reads the email of whom Access signed in", async () => {
    expect(await accessEmail(await requestWith({}), SETTINGS, keys)).toBe("ada@example.com");
    expect(await accessEmail(await requestWith({ email: "Ada@Example.com" }), SETTINGS, keys)).toBe(
      "ada@example.com",
    );
  });

  it("knows until when a sign-in lasts, which a token's holder has no end of", async () => {
    const until = signedInUntil(await requestWith({ expires: "1h" })) ?? 0;
    expect(Math.abs(until - Date.now() - 3_600_000)).toBeLessThan(60_000);
    expect(signedInUntil(new Request("https://agents.example/"))).toBeUndefined();
    const broken = { headers: { "cf-access-jwt-assertion": "a.b.c" } };
    expect(signedInUntil(new Request("https://agents.example/", broken))).toBeUndefined();
  });

  it("refuses tokens for other apps, teams, times or keys", async () => {
    const refused = [
      new Request("https://agents.example/"),
      new Request("https://agents.example/", {
        headers: { "cf-access-authenticated-user-email": "ada@example.com" },
      }),
      new Request("https://agents.example/", { headers: { "cf-access-jwt-assertion": "a.b.c" } }),
      await requestWith({ audience: "another-app" }),
      await requestWith({ issuer: "https://other.cloudflareaccess.com" }),
      await requestWith({ expires: "-1m" }),
      await requestWith({}, theirs.privateKey),
    ];
    for (const request of refused) {
      expect(await accessEmail(request, SETTINGS, keys)).toBeUndefined();
    }
  });

  it("is off until every setting is there", () => {
    const all = { teamDomain: "t", audience: "a", emails: " Ada@example.com, " };
    expect(accessSettings(all)?.emails).toEqual(new Set(["ada@example.com"]));
    for (const missing of ["teamDomain", "audience", "emails"]) {
      expect(accessSettings({ ...all, [missing]: "" })).toBeUndefined();
    }
  });
});

function ask(method: string, path: string, headers: Record<string, string> = {}) {
  const url = new URL(`https://agents.example${path}`);
  const web = webRequest(url, true);
  if (web?.kind !== "api") {
    throw new Error(`${path} is no call of the page`);
  }
  return webRefusal(new Request(url, { method, headers }), web.url);
}

const kindOf = (path: string) => webRequest(new URL(`https://agents.example${path}`))?.kind;

it("keeps the page's addresses apart from those of the token API", () => {
  expect(kindOf("/standing")).toBe("page");
  expect(kindOf("/scheduled")).toBe("page");
  expect(kindOf("/cost")).toBe("page");
  expect(kindOf("/usage")).toBe("page");
  expect(kindOf("/settings")).toBe("page");
  expect(kindOf("/settings/secrets")).toBe("page");
  expect(kindOf("/api/usage-report?days=1")).toBe("api");
  for (const path of [
    "/usage-report?days=1",
    "/bills?month=2026-12",
    "/search?q=x",
    "/limits",
    "/agents/a1/usage",
  ]) {
    expect(kindOf(path)).toBeUndefined();
  }
});

describe("what the page may ask for", () => {
  const own = { origin: "https://agents.example" };

  it("reads and works agents", () => {
    expect(ask("GET", "/api/list")).toBeUndefined();
    for (const path of [
      "",
      "/a1",
      "/a1/stream",
      "/a1/snapshot",
      "/a1/since-asked",
      "/a1/entries",
      "/a1/entries/4",
      "/a1/changes",
      "/a1/usage",
    ]) {
      expect(ask("GET", `/api/agents${path}`)).toBeUndefined();
    }
    expect(ask("GET", "/api/agents/a1/files", { "sec-fetch-site": "same-origin" })).toBeUndefined();
    expect(ask("GET", "/api/agents/a1/files")).toBe("sent from another site");
    expect(ask("GET", "/api/agents/a1/files", { "sec-fetch-site": "cross-site" })).toBe(
      "sent from another site",
    );
    expect(ask("GET", "/api/voice/voices", { "sec-fetch-site": "same-origin" })).toBeUndefined();
    expect(ask("GET", "/api/voice/voices")).toBe("sent from another site");
    expect(ask("GET", "/api/drafts/new")).toBeUndefined();
    expect(
      ask("GET", "/api/drafts/new?revision=", { "sec-fetch-site": "same-origin" }),
    ).toBeUndefined();
    expect(ask("GET", "/api/drafts/new?revision=")).toBe("sent from another site");
    for (const path of ["", "/a1/messages", "/a1/abort", "/a1/stop", "/a1/archive"]) {
      expect(ask("POST", `/api/agents${path}`, own)).toBeUndefined();
    }
  });

  it("opens a desktop, only from the page itself", () => {
    const socket = { upgrade: "websocket" };
    for (const channel of ["stream", "control"]) {
      const path = `/api/agents/a1/desktop/${channel}`;
      expect(ask("GET", path, { ...own, ...socket })).toBeUndefined();
      expect(ask("GET", path, { origin: "https://evil.example", ...socket })).toBeDefined();
      expect(ask("GET", path, socket)).toBeDefined();
      expect(ask("GET", path, own)).toBeDefined();
    }
    for (const path of ["machine", "stream", "desktop", "desktop/audio"]) {
      expect(ask("GET", `/api/agents/a1/${path}`, { ...own, ...socket })).toBeDefined();
    }
    expect(ask("POST", "/api/agents/a1/desktop", own)).toBeUndefined();
    const shell = "/api/agents/a1/terminal?cols=80&rows=24";
    expect(ask("GET", shell, { ...own, ...socket })).toBeUndefined();
    expect(ask("GET", shell, { origin: "https://evil.example", ...socket })).toBeDefined();
    expect(ask("GET", shell, socket)).toBeDefined();
  });

  it("picks models, brings files and shows pictures", () => {
    for (const path of [
      "/models",
      "/limits",
      "/usage-report",
      "/bills",
      "/search",
      "/search/said",
      "/files/f1",
      "/agents/a1/entries/4/images/0",
    ]) {
      expect(ask("GET", `/api${path}`)).toBeUndefined();
    }
    for (const path of [
      "/files",
      "/agents/a1/settings",
      "/agents/a1/name",
      "/agents/a1/compact",
      "/agents/a1/skip",
      "/agents/a1/retry",
      "/agents/a1/watches",
      "/agents/a1/seen",
      "/agents/a1/pin",
    ]) {
      expect(ask("POST", `/api${path}`, own)).toBeUndefined();
    }
    const id = "61e739e5-4e41-44ba-9163-39fac91bbd4b";
    expect(ask("POST", "/api/files/parts?name=film.mp4&size=9", own)).toBeUndefined();
    expect(ask("PUT", `/api/files/${id}/parts/12?upload=u`, own)).toBeUndefined();
    expect(ask("POST", `/api/files/${id}/whole?upload=u`, own)).toBeUndefined();
    expect(ask("DELETE", `/api/files/${id}/parts?upload=u`, own)).toBeUndefined();
    expect(ask("PUT", `/api/files/${id}/parts/12?upload=u`)).toBe("sent from another site");
    expect(ask("DELETE", `/api/files/${id}`, own)).toBe("not available here");
    expect(ask("GET", "/api/files")).toBe("not available here");
    expect(ask("DELETE", "/api/files/f1", own)).toBe("not available here");
  });

  it("sets and removes secrets, whose names it sees", () => {
    expect(ask("GET", "/api/secrets?repo=me%2Fshop")).toBeUndefined();
    expect(ask("PUT", "/api/secrets/KEY?repo=me%2Fshop", own)).toBeUndefined();
    expect(ask("DELETE", "/api/secrets/KEY", own)).toBeUndefined();
    expect(ask("PUT", "/api/secrets/KEY")).toBe("sent from another site");
    expect(ask("DELETE", "/api/secrets/KEY", { origin: "https://evil.example" })).toBe(
      "sent from another site",
    );
    expect(ask("POST", "/api/secrets/KEY", own)).toBe("not available here");
    expect(ask("PUT", "/api/secrets", own)).toBe("not available here");
  });

  it("signs in to models and stores keys", () => {
    for (const path of ["/whoami", "/credentials", "/logins", "/logins/l1"]) {
      expect(ask("GET", `/api${path}`)).toBeUndefined();
    }
    expect(ask("POST", "/api/logins", own)).toBeUndefined();
    expect(ask("POST", "/api/logins/l1", own)).toBeUndefined();
    expect(ask("DELETE", "/api/logins/l1", own)).toBeUndefined();
    expect(ask("PUT", "/api/credentials/github", own)).toBeUndefined();
    expect(ask("DELETE", "/api/credentials/openai-codex", own)).toBeUndefined();
    expect(ask("POST", "/api/logins")).toBe("sent from another site");
    expect(ask("PUT", "/api/credentials/github")).toBe("sent from another site");
    expect(ask("GET", "/api/credentials/github")).toBe("not available here");
    expect(ask("PUT", "/api/credentials/a/b", own)).toBe("not available here");
  });

  it("connects and disconnects connectors, and adds its person's own", () => {
    expect(ask("GET", "/api/connectors")).toBeUndefined();
    expect(ask("POST", "/api/connectors/notion", own)).toBeUndefined();
    expect(ask("DELETE", "/api/connectors/notion", own)).toBeUndefined();
    expect(ask("POST", "/api/connectors/notion")).toBe("sent from another site");
    expect(ask("PUT", "/api/connectors/sentry", own)).toBeUndefined();
    expect(ask("PUT", "/api/connectors/sentry")).toBe("sent from another site");
    expect(ask("POST", "/api/connectors/gmail-alt/sign-in", own)).toBeUndefined();
    expect(ask("POST", "/api/connectors/gmail-alt/sign-in")).toBe("sent from another site");
    expect(ask("POST", "/api/connectors", own)).toBe("not available here");
  });

  it("shares agents and manages the workspace's members", () => {
    expect(ask("GET", "/api/workspace")).toBeUndefined();
    expect(ask("GET", "/api/agents?all=1&shared=1")).toBeUndefined();
    expect(ask("GET", "/api/files/f1?agent=a1")).toBeUndefined();
    expect(ask("PUT", "/api/workspace", own)).toBeUndefined();
    expect(ask("GET", "/api/projects")).toBeUndefined();
    expect(ask("GET", "/api/projects/3f0c/agents")).toBeUndefined();
    expect(ask("DELETE", "/api/projects/3f0c/agents", own)).toBe("not available here");
    expect(ask("POST", "/api/projects", own)).toBeUndefined();
    expect(ask("POST", "/api/projects")).toBe("sent from another site");
    expect(ask("PUT", "/api/projects/3f0c", own)).toBeUndefined();
    expect(ask("DELETE", "/api/projects/3f0c", own)).toBeUndefined();
    expect(ask("POST", "/api/projects/3f0c", own)).toBe("not available here");
    expect(ask("POST", "/api/agents/a1/project", own)).toBeUndefined();
    expect(ask("PUT", "/api/workspace/project", own)).toBe("not available here");
    expect(ask("PUT", "/api/workspace/members", own)).toBe("not available here");
    expect(ask("POST", "/api/agents/a1/sharing", own)).toBeUndefined();
    expect(ask("POST", "/api/files?name=a.png&agent=a1", own)).toBeUndefined();
    expect(ask("POST", "/api/users", own)).toBeUndefined();
    expect(ask("DELETE", "/api/users/bob", own)).toBeUndefined();
    for (const [method, path] of [
      ["PUT", "/api/workspace"],
      ["POST", "/api/agents/a1/sharing"],
      ["POST", "/api/users"],
      ["DELETE", "/api/users/bob"],
    ] as const) {
      expect(ask(method, path)).toBe("sent from another site");
    }
    expect(ask("GET", "/api/users")).toBe("not available here");
    expect(ask("GET", "/api/agents/a1/sharing")).toBe("not available here");
    expect(ask("DELETE", "/api/workspace", own)).toBe("not available here");
    expect(ask("PUT", "/api/users/bob", own)).toBe("not available here");
  });

  it("reads what waits for approval, and decides one call at a time", () => {
    const key = "0f".repeat(32);
    expect(ask("GET", "/api/approvals")).toBeUndefined();
    expect(ask("POST", `/api/approvals/${key}`, own)).toBeUndefined();
    for (const path of ["/api/said", "/api/said/a-key/0"]) {
      expect(ask("POST", path, own)).toBeUndefined();
      expect(ask("GET", path, own)).toBe("not available here");
    }
    expect(ask("POST", `/api/approvals/${key}`)).toBe("sent from another site");
    expect(ask("POST", `/api/approvals/${key}`, { origin: "https://evil.example" })).toBe(
      "sent from another site",
    );
    for (const path of ["", "/0f0f", `/${key}/x`]) {
      expect(ask("POST", `/api/approvals${path}`, own)).toBe("not available here");
    }
    expect(ask("GET", `/api/approvals/${key}`)).toBe("not available here");
  });

  it("manages Chrome profiles and attaches them to sandboxes", () => {
    expect(ask("GET", "/api/sandbox-provider")).toBeUndefined();
    expect(ask("PUT", "/api/sandbox-provider", own)).toBeUndefined();
    expect(ask("PUT", "/api/sandbox-provider")).toBe("sent from another site");
    expect(ask("GET", "/api/runners")).toBeUndefined();
    expect(ask("POST", "/api/runners", own)).toBe("not available here");
    expect(ask("DELETE", "/api/runners/mac", own)).toBe("not available here");
    expect(ask("GET", "/api/profiles")).toBeUndefined();
    expect(ask("POST", "/api/profiles", own)).toBeUndefined();
    expect(ask("DELETE", "/api/profiles/claude", own)).toBeUndefined();
    expect(ask("GET", "/api/agents/a1/profile")).toBeUndefined();
    expect(ask("PUT", "/api/agents/a1/profile", own)).toBeUndefined();
    expect(ask("POST", "/api/agents/a1/stop-sandbox", own)).toBeUndefined();
    for (const [method, path] of [
      ["POST", "/api/profiles"],
      ["DELETE", "/api/profiles/claude"],
      ["PUT", "/api/agents/a1/profile"],
      ["POST", "/api/agents/a1/stop-sandbox"],
    ] as const) {
      expect(ask(method, path)).toBe("sent from another site");
    }
  });

  it("reaches nothing else", () => {
    const paths = ["tokens", "egress", "jobs", "instructions"];
    for (const path of [...paths, "agents/a1/terminal", "agents/a1/machine", "agents/a1/../../x"]) {
      expect(ask("GET", `/api/${path}`)).toBe("not available here");
      expect(ask("POST", `/api/${path}`, own)).toBe("not available here");
    }
    expect(ask("DELETE", "/api/agents/a1", own)).toBe("not available here");
    expect(ask("PATCH", "/api/secrets/KEY", own)).toBe("not available here");
    expect(ask("CONSTRUCTOR", "/api/secrets/KEY", own)).toBe("not available here");
    expect(ask("GET", "/api/agents/a1/stream", { upgrade: "websocket" })).toBe(
      "not available here",
    );
  });

  it("takes changes from its own origin only", () => {
    expect(ask("POST", "/api/agents")).toBe("sent from another site");
    expect(ask("POST", "/api/agents", { origin: "https://evil.example" })).toBe(
      "sent from another site",
    );
  });

  it("leaves the token API's addresses alone", () => {
    for (const path of ["/agents", "/agents/a1", "/whoami", "/a", "/newer", "/assets/../agents"]) {
      expect(webRequest(new URL(`https://agents.example${path}`), true)).toBeUndefined();
    }
  });
});

it("reads bold and italics, which marked-cjk-friendly 0.1.4 breaks", () => {
  expect(parse("**b** *i*")).toMatchObject([
    { children: [{ type: "strong" }, { type: "text" }, { type: "emphasis" }] },
  ]);
});

it("sends a comment on a changed line with the line it is about", () => {
  const chip = {
    kind: "comment" as const,
    id: "c",
    label: "a.ts:12 rename it",
    on: "`web/a.ts` line 12",
    code: "const a = 1;",
    text: "Rename it.",
  };
  expect(toSend([chip, "Then push.", { ...chip, on: "`b.ts` line 3" }])).toEqual({
    files: [],
    text: "On `web/a.ts` line 12:\n```\nconst a = 1;\n```\n\nRename it.\n\nThen push.\n\nOn `b.ts` line 3:\n```\nconst a = 1;\n```\n\nRename it.",
  });
});

const patchRows = (...lines: Array<string>) =>
  parsePatch(["@@ -1,2 +1,9 @@", ...lines].join("\n")).rows;

function picked(lines: Array<string>, text: string) {
  const among = patchRows(...lines);
  const row = among.find((one) => one.text === text);
  if (row === undefined) {
    throw new Error("no such line");
  }
  return { row, among };
}

it("keeps a comment on its line when the patch changes, or says that the line moved on", () => {
  const line = picked([" a {", "+one();", " }"], "one();");
  expect(placeOf(line.among, line)).toBe(2);
  expect(placeOf(patchRows(" a {", "+zero();", "+one();", " }"), line)).toBe(3);
  expect(placeOf(patchRows(" a {", "+two();", " }"), line)).toBeUndefined();
  expect(placeOf(patchRows(" a {", "+one();", "+one();", " }"), line)).toBeUndefined();
  expect(lineWords("a.ts", { row: line.row, isStale: true })).toBe(
    "`a.ts` line 2, which has changed since",
  );
});

it("never moves a comment from a line that is gone to another like it", () => {
  const twice = picked([" a {", "+return;", " }", " b {", "+return;", " }"], "return;");
  expect(placeOf(patchRows(" a {", " }", " b {", "+return;", " }"), twice)).toBeUndefined();
  const once = picked([" a {", "+return;", " done", " b {", " end"], "return;");
  expect(placeOf(patchRows(" a {", " done", " b {", "+return;", " end"), once)).toBeUndefined();
});

it("opens a fold for each new link into it, and leaves it as the reader put it otherwise", () => {
  const first = revealed({ open: false, target: undefined }, "18-1");
  expect(first).toEqual({ open: true, target: "18-1" });
  const closed = { ...first, open: false };
  expect(revealed(closed, "18-1")).toBe(closed);
  expect(revealed(closed, "24-0").open).toBe(true);
  expect(revealed(closed, undefined).open).toBe(false);
  expect(revealed(first, undefined).open).toBe(true);
});

const page = () => new Response("<html>", { headers: { "content-type": "text/html" } });

it("never lets a browser keep the page in place of a missing file", () => {
  const missing = assetAnswer(page(), "file", "/assets/index-1.js");
  expect([missing.status, missing.headers.get("cache-control")]).toEqual([404, "no-store"]);
  expect(assetAnswer(page(), "page").headers.get("cache-control")).toBe("no-store");
  const script = new Response("1", { headers: { "content-type": "text/javascript" } });
  expect(assetAnswer(script, "file", "/assets/index-1.js").headers.get("cache-control")).toContain(
    "immutable",
  );
});

describe("machine and runner choice on New thread", () => {
  it("lists only active runners, online ones first", () => {
    const runners = [
      { id: "old", owner: "ada", name: "Old", online: true, createdAt: 1, revokedAt: 2 },
      { id: "studio", owner: "ada", name: "Mac Studio", online: false, createdAt: 2 },
      { id: "mini", owner: "ada", name: "Mac mini", online: true, createdAt: 3 },
      { id: "air", owner: "ada", name: "MacBook Air", online: true, createdAt: 4 },
    ];
    expect(activeRunners(runners).map((runner) => runner.id)).toEqual(["mini", "air", "studio"]);
  });

  it("flags runner conflicts with repositories and Antigravity models", () => {
    const settings = { provider: "cloudflare" as const, hasKey: true };
    expect(
      sandboxChoice(settings, "runner:mac", undefined, "anthropic/claude-opus-4-6", false).conflict,
    ).toBeUndefined();
    expect(
      sandboxChoice(settings, "runner:mac", undefined, "anthropic/claude-opus-4-6", true).conflict,
    ).toContain("repository");
    expect(
      sandboxChoice(settings, "runner:mac", undefined, "antigravity/pro", false).conflict,
    ).toContain("Cloudflare");
    expect(sandboxChoice(settings, "e2b", undefined, "antigravity/pro", false).conflict).toContain(
      "Choose another sandbox",
    );
  });
});
