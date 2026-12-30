import { describe, expect, it } from "vite-plus/test";
import { signInPage } from "../src/sign-in-page.ts";

const end = {
  worked: true,
  title: "Gmail (alt) is connected",
  detail: "New agents can use it.",
  settings: "https://agents.example.com/settings",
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
