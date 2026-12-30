import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { guestSkills } from "../scripts/guest-skills.ts";

test("the Worker supplies a reproducible, complete skills tree under skills/", async () => {
  const root = mkdtempSync(join(tmpdir(), "guest-skills-"));
  try {
    const path = "skills/docx/scripts/office/tool.py";
    mkdirSync(join(root, "skills/docx/scripts/office"), { recursive: true });
    writeFileSync(join(root, "skills/docx/SKILL.md"), "see scripts/office/tool.py");
    writeFileSync(join(root, path), "print('hello')", { mode: 0o755 });
    const bundle = guestSkills(root);
    utimesSync(join(root, path), 1, 1);
    expect(guestSkills(root)).toEqual(bundle);
    vi.stubGlobal("GUEST_SKILLS", bundle);
    const { skillsArchive, SKILLS_SIZE, SKILLS_SHA256 } = await import("../src/remote-skills.ts");
    const bytes = Buffer.from(await skillsArchive().arrayBuffer());
    expect(bytes.length).toBe(SKILLS_SIZE);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(SKILLS_SHA256);
    const out = join(root, "opt");
    mkdirSync(out);
    execFileSync("tar", ["-xzf", "-", "-C", out], { input: bytes });
    expect(readFileSync(join(out, path), "utf8")).toBe("print('hello')");
    expect(statSync(join(out, path)).mode & 0o111).toBe(0o111);
    writeFileSync(join(root, "skills/docx/SKILL.md"), "revised");
    expect(guestSkills(root).sha256).not.toBe(SKILLS_SHA256);
    symlinkSync("/etc/passwd", join(root, "skills/docx/linked"));
    expect(() => guestSkills(root)).toThrow("Unsupported skill entry");
  } finally {
    vi.unstubAllGlobals();
    rmSync(root, { recursive: true, force: true });
  }
});
