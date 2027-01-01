import { describe, expect, it } from "vite-plus/test";
import {
  findSecretMatches,
  isForbiddenTrackedPath,
  parseDenylist,
} from "../scripts/check-public.ts";

describe("check:public deterministic leak guard", () => {
  it("blocks tracked secret files while allowing example templates", () => {
    expect(isForbiddenTrackedPath(".env")).toBe("tracked-env");
    expect(isForbiddenTrackedPath("sub/.env.local")).toBe("tracked-env");
    expect(isForbiddenTrackedPath(".dev.vars")).toBe("tracked-dev-vars");
    expect(isForbiddenTrackedPath("certs/server.pem")).toBe("tracked-private-key");
    expect(isForbiddenTrackedPath("bootstrap-secrets.json")).toBe("tracked-bootstrap-secrets");
    expect(isForbiddenTrackedPath("public-commit-map.txt")).toBe("tracked-commit-map");

    expect(isForbiddenTrackedPath(".env.example")).toBeUndefined();
    expect(isForbiddenTrackedPath(".dev.vars.example")).toBeUndefined();
    expect(isForbiddenTrackedPath(".dev.vars.offline")).toBeUndefined();
    expect(isForbiddenTrackedPath("src/index.ts")).toBeUndefined();
  });

  it("catches real-shaped tokens and private keys while allowing synthetic test fixtures", () => {
    const realGithub = ["ghp", "9kLmN2pQrStUvWxYz7890AbCdEfGhIj"].join("_");
    const realAnthropic = ["sk-ant-api03", "9kLmN2pQrStUvWxYz7890AbCdEfGhIj"].join("-");
    const realCloudToken = ["ca", "4f9b2c1d8e7a60531f2e4d8c9a7b60514e3d2c1b0a9f8e7d"].join("_");
    const realPem = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");

    expect(findSecretMatches("src/example.ts", `const t = "${realGithub}";`)).toHaveLength(1);
    expect(findSecretMatches("src/example.ts", `const k = "${realAnthropic}";`)).toHaveLength(1);
    expect(findSecretMatches("src/example.ts", `const b = "${realCloudToken}";`)).toHaveLength(1);
    expect(findSecretMatches("src/example.ts", realPem)).toHaveLength(1);

    // Synthetic test fixtures pass cleanly.
    const fakeGithub = ["ghp", "1234567890abcdefghijklmnop"].join("_");
    const fakeCloudToken = ["ca", "1234567890abcdef1234567890abcdef1234567890abcdef"].join("_");
    expect(findSecretMatches("test/fixture.test.ts", `const t = "${fakeGithub}";`)).toEqual([]);
    expect(findSecretMatches("test/fixture.test.ts", `const b = "${fakeCloudToken}";`)).toEqual([]);
    expect(
      findSecretMatches("src/example.ts", `const t = "${realGithub}"; // public-check-allow`),
    ).toEqual([]);
  });

  it("enforces optional local denylist literals and regexes", () => {
    const denylist = parseDenylist("# comment\nsecret-tenant.example\n/acct_[0-9a-f]{8}/i\n");
    expect(
      findSecretMatches("docs/readme.md", "Visit https://secret-tenant.example/now", denylist),
    ).toHaveLength(1);
    expect(findSecretMatches("src/cfg.ts", "const id = 'acct_deadbeef';", denylist)).toHaveLength(
      1,
    );
    expect(findSecretMatches("src/cfg.ts", "const id = 'clean';", denylist)).toEqual([]);
  });
});
