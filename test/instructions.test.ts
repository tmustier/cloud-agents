import { describe, expect, it } from "vite-plus/test";
import { instructionSections, instructionsText, withoutSections } from "../src/instructions.ts";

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
    const cloud = instructionSections(both, "sandbox") ?? "";
    expect(cloud.indexOf("Mine.")).toBeGreaterThan(cloud.indexOf("Be kind."));
    expect(cloud).not.toContain("Hide them.");
    expect(instructionSections(both, "runner")).toContain("Hide them.");
  });

  it("uses today's introduction even for agents that saved an earlier one", () => {
    const sections = instructionSections({ personal: "My own AGENTS.md guidance." }, "runner");
    const previous = `These are your owner's standing instructions. Old guidance.\n\n${sections}`;
    const current = instructionsText(sections);
    expect(instructionsText(previous)).toBe(current);
    expect(current).toContain("Personal instructions take precedence");
    expect(current?.split("<personal>")[0]).not.toContain("AGENTS.md");
    expect(current).toContain("My own AGENTS.md guidance.");
  });

  it("says nothing without any", () => {
    expect(instructionsText(instructionSections({ personal: " \n" }, "sandbox"))).toBeUndefined();
  });
});
