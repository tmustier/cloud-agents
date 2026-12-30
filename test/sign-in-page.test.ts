import { describe, expect, it } from "vite-plus/test";
import { overdueAnswer, signInPage } from "../src/sign-in-page.ts";

const end = {
  worked: true,
  title: "Gmail (alt) is connected",
  detail: "New agents can use it.",
  settings: "https://agents.example.com/settings",
};

const seen = async (agent: string) => {
  const request = new Request("https://x/connectors/callback?state=a", {
    headers: { "user-agent": agent },
  });
  const answer = overdueAnswer(request, end.settings);
  expect(answer.status).toBe(400);
  return answer.text();
};

describe("what a connection's sign-in ends on", () => {
  it("marks the ✕ only where a browser lies over the app", () => {
    expect(signInPage({ ...end, isOver: true })).toContain('class="close"');
    const inTab = signInPage({ ...end, isOver: false });
    expect(inTab).not.toContain('class="close"');
    expect(inTab).toContain('href="https://agents.example.com/settings"');
  });

  it("shows a service's own words as text", () => {
    const page = signInPage({
      ...end,
      worked: false,
      detail: '<script>alert("1")</script>',
      isOver: true,
    });
    expect(page).toContain("&lt;script&gt;alert(&quot;1&quot;)&lt;/script&gt;");
    expect(page).toContain("and try again");
  });
});

describe("a sign-in's address once it is used or too old", () => {
  it("marks the ✕ on an iPhone, and leads back by a button elsewhere", async () => {
    expect(await seen("Mozilla/5.0 (iPhone; CPU iPhone OS 27_4)")).toContain('class="close"');
    const android = await seen("Mozilla/5.0 (Linux; Android 16)");
    expect(android).not.toContain('class="close"');
    expect(android).toContain("Back to Settings");
  });
});
