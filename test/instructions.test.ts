import { describe, expect, it } from "vite-plus/test";
import { instructionsText, withoutSections } from "../src/instructions.ts";

const SHARED =
  "# Shared\n\nBe kind.\n\n## Writing\n\nShort.\n\n## Working locally\n\n### Browsers\n\nHide them.\n\n## Last\n\nEnd.";

describe("instructions", () => {
  it("leaves out a section with everything under it", () => {
    const text = withoutSections(SHARED, new Set(["working locally"]));
    expect(text).toContain("Short.");
    expect(text).toContain("## Last\n\nEnd.");
    expect(text).not.toMatch(/locally|Browsers|Hide/);
  });

  it("takes no heading from a code block", () => {
    const text = "## Working locally\n\n```\n## Last\n```\n\n## Kept";
    expect(withoutSections(text, new Set(["working locally"]))).toBe("## Kept");
  });

  it("puts the personal ones last, and keeps what is about the Mac for an agent on it", () => {
    const both = { shared: SHARED, personal: "Mine." };
    const cloud = instructionsText(both, "sandbox") ?? "";
    expect(cloud.indexOf("Mine.")).toBeGreaterThan(cloud.indexOf("Be kind."));
    expect(cloud).not.toContain("Hide them.");
    expect(instructionsText(both, "runner")).toContain("Hide them.");
  });

  it("says nothing without any", () => {
    expect(instructionsText({ personal: " \n" }, "sandbox")).toBeUndefined();
  });
});
