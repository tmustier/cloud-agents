import { parse } from "@earendil-works/elanor-markdown/core";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vite-plus/test";
import { accessEmail, accessSettings } from "../src/access.ts";
import { parsePatch } from "../clients/pi-roam/patch-model.ts";
import { toSend } from "../web/draft.ts";
import { lineWords, placeOf } from "../web/line-comment.ts";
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
  it("lets in an allowed person whom Access signed in", async () => {
    expect(await accessEmail(await requestWith({}), SETTINGS, keys)).toBe("ada@example.com");
    expect(await accessEmail(await requestWith({ email: "Ada@Example.com" }), SETTINGS, keys)).toBe(
      "ada@example.com",
    );
  });

  it("refuses anyone else, and tokens for other apps, teams, times or keys", async () => {
    const refused = [
      new Request("https://agents.example/"),
      new Request("https://agents.example/", {
        headers: { "cf-access-authenticated-user-email": "ada@example.com" },
      }),
      new Request("https://agents.example/", { headers: { "cf-access-jwt-assertion": "a.b.c" } }),
      await requestWith({ email: "eve@example.com" }),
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
  const web = webRequest(url);
  if (web?.kind !== "api") {
    throw new Error(`${path} is no call of the page`);
  }
  return webRefusal(new Request(url, { method, headers }), web.url);
}

describe("what the page may ask for", () => {
  const own = { origin: "https://agents.example" };

  it("reads and works agents", () => {
    for (const path of [
      "",
      "/a1",
      "/a1/stream",
      "/a1/entries",
      "/a1/entries/4",
      "/a1/changes",
      "/a1/files",
    ]) {
      expect(ask("GET", `/api/agents${path}`)).toBeUndefined();
    }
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
    for (const path of ["terminal", "machine", "stream", "desktop", "desktop/audio"]) {
      expect(ask("GET", `/api/agents/a1/${path}`, { ...own, ...socket })).toBeDefined();
    }
    expect(ask("POST", "/api/agents/a1/desktop", own)).toBeUndefined();
  });

  it("picks models, brings files and shows pictures", () => {
    for (const path of ["/models", "/files/f1", "/agents/a1/entries/4/images/0"]) {
      expect(ask("GET", `/api${path}`)).toBeUndefined();
    }
    for (const path of [
      "/files",
      "/agents/a1/settings",
      "/agents/a1/name",
      "/agents/a1/compact",
      "/agents/a1/watches",
      "/agents/a1/seen",
      "/agents/a1/pin",
    ]) {
      expect(ask("POST", `/api${path}`, own)).toBeUndefined();
    }
    expect(ask("GET", "/api/files")).toBe("not available here");
    expect(ask("DELETE", "/api/files/f1", own)).toBe("not available here");
  });

  it("sees which secrets there are, without changing them", () => {
    expect(ask("GET", "/api/secrets?repo=me%2Fshop")).toBeUndefined();
    expect(ask("PUT", "/api/secrets/KEY", own)).toBe("not available here");
    expect(ask("POST", "/api/secrets/KEY", own)).toBe("not available here");
    expect(ask("DELETE", "/api/secrets/KEY", own)).toBe("not available here");
  });

  it("reads what waits for approval, and decides one call at a time", () => {
    const key = "0f".repeat(32);
    expect(ask("GET", "/api/approvals")).toBeUndefined();
    expect(ask("POST", `/api/approvals/${key}`, own)).toBeUndefined();
    expect(ask("POST", `/api/approvals/${key}`)).toBe("sent from another site");
    expect(ask("POST", `/api/approvals/${key}`, { origin: "https://evil.example" })).toBe(
      "sent from another site",
    );
    for (const path of ["", "/0f0f", `/${key}/x`]) {
      expect(ask("POST", `/api/approvals${path}`, own)).toBe("not available here");
    }
    expect(ask("GET", `/api/approvals/${key}`)).toBe("not available here");
  });

  it("reaches nothing else", () => {
    const paths = ["users", "tokens", "credentials", "connectors", "runners", "egress"];
    for (const path of [...paths, "agents/a1/terminal", "agents/a1/machine", "agents/a1/../../x"]) {
      expect(ask("GET", `/api/${path}`)).toBe("not available here");
      expect(ask("POST", `/api/${path}`, own)).toBe("not available here");
    }
    expect(ask("DELETE", "/api/agents/a1", own)).toBe("not available here");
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
      expect(webRequest(new URL(`https://agents.example${path}`))).toBeUndefined();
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
    text: "On `web/a.ts` line 12:\n> const a = 1;\n\nRename it.\n\nThen push.\n\nOn `b.ts` line 3:\n> const a = 1;\n\nRename it.",
  });
});

it("keeps a comment on its line when the patch changes, or says that the line moved on", () => {
  const before = parsePatch("@@ -1,2 +1,3 @@\n a {\n+  one();\n }").rows;
  const line = before.find((row) => row.text === "  one();");
  if (line === undefined) {
    throw new Error("no such line");
  }
  expect(placeOf(before, line)).toBe(2);
  const after = parsePatch("@@ -1,2 +1,4 @@\n a {\n+  zero();\n+  one();\n }").rows;
  const place = placeOf(after, line);
  expect(place === undefined ? undefined : after[place]).toMatchObject({
    text: "  one();",
    new: 3,
  });
  for (const text of ["+  two();", "+  one();\n+  one();"]) {
    expect(placeOf(parsePatch(`@@ -1,2 +1,4 @@\n a {\n${text}\n }`).rows, line)).toBeUndefined();
  }
  expect(lineWords("a.ts", { row: line, isStale: true })).toBe(
    "`a.ts` line 2, which has changed since",
  );
});

const page = () => new Response("<html>", { headers: { "content-type": "text/html" } });

it("never lets a browser keep the page in place of a missing file", () => {
  const missing = assetAnswer(page(), "file", true);
  expect([missing.status, missing.headers.get("cache-control")]).toEqual([404, "no-store"]);
  expect(assetAnswer(page(), "page").headers.get("cache-control")).toBe("no-store");
  const script = new Response("1", { headers: { "content-type": "text/javascript" } });
  expect(assetAnswer(script, "file", true).headers.get("cache-control")).toContain("immutable");
});
