import browser from "../src/browser-parts.json";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vite-plus/test";
import { guestSkills } from "../scripts/guest-skills.ts";
import { E2bMachine } from "../src/e2b-machine.ts";
import { SailboxMachine } from "../src/sailbox-machine.ts";
import type { RemoteLease } from "../src/remote-machine.ts";
import { fake } from "./node-worker.ts";

const unused = async () => {
  throw new Error("unexpected install");
};

it.each(["e2b", "sailbox"])(
  "stages the same versioned skill tree on fresh and existing %s guests, once per version",
  async (provider) => {
    const root = mkdtempSync(join(tmpdir(), "remote-skills-"));
    try {
      mkdirSync(join(root, "skills/theory-of-mind"), { recursive: true });
      mkdirSync(join(root, "desktop"));
      mkdirSync(join(root, "usr/bin"), { recursive: true });
      writeFileSync(join(root, "desktop/chrome-policy.json"), '{"BrowserSignin":0}');
      const bundle = (value: string) => {
        writeFileSync(join(root, "skills/theory-of-mind/SKILL.md"), value);
        const archive = guestSkills(root, true);
        return {
          digest: archive.sha256,
          archive: () => new Response(Buffer.from(archive.base64, "base64")),
        };
      };
      const read = () => readFileSync(join(root, "opt/skills/theory-of-mind/SKILL.md"), "utf8");
      const first = bundle("First");
      const second = bundle("Second");
      let lease: RemoteLease | undefined;
      let transfers = 0;
      const transfer = async (script: string, asset: Response) => {
        transfers++;
        const result = spawnSync(
          "sh",
          ["-ec", script.replaceAll(/(?<!\w)\/(opt|usr|etc)\b/g, `${root}/$1`)],
          {
            input: Buffer.from(await asset.arrayBuffer()),
          },
        );
        if (result.status !== 0) {
          throw new Error(result.stderr.toString());
        }
      };
      class E2b extends E2bMachine {
        protected override async install() {}
        protected override bootstrap = transfer;
      }
      class Sailbox extends SailboxMachine {
        protected override async install() {}
        protected override bootstrap = transfer;
      }
      const guest = (skills: typeof first) => {
        const options = {
          skills,
          daemon: unused,
          runtime: unused,
          squashfuse: unused,
          proxy: true,
          load: () => lease,
          save: (next: RemoteLease | undefined) => {
            lease = next;
          },
          call: async () => Response.json({ id: "machine", cpu: 2, memory: 2048 }),
        };
        return provider === "e2b" ? new E2b(options) : new Sailbox(options);
      };
      const network = { routed: false, egress: () => fake<Fetcher>({}) };
      const fresh = guest(first);
      expect(fresh.builtInSkills).toBe(true);
      expect(await fresh.start()).toBe("fresh");
      expect(read()).toBe("First");
      expect(readFileSync(join(root, "usr/bin/chromium"), "utf8")).toContain(
        "ensure-guest-browser",
      );
      expect(readFileSync(join(root, "usr/local/bin/agent-browser"), "utf8")).toContain(
        "AGENT_BROWSER_PROXY",
      );
      expect(
        readFileSync(join(root, "usr/local/libexec/guest-browser-parts"), "utf8")
          .trim()
          .split("\n"),
      ).toEqual([browser.sha256, ...browser.parts.map((part) => part.sha256)]);
      expect(
        readFileSync(join(root, "etc/opt/chrome/policies/managed/cloud-agents.json"), "utf8"),
      ).toBe('{"BrowserSignin":0}');
      await fresh.pause();
      expect(await guest(first).start()).toBe("resumed");
      await guest(first).configure(network);
      expect(transfers).toBe(1);
      await expect(guest({ ...second, archive: first.archive }).configure(network)).rejects.toThrow(
        "checksum",
      );
      expect(read()).toBe("First");
      expect(lease?.skillsDigest).toBe(first.digest);
      const warm = guest(second);
      await warm.configure(network);
      expect(read()).toBe("Second");
      expect(transfers).toBe(3);
      await warm.pause();
      if (!lease) {
        throw new Error("missing lease");
      }
      delete lease.skillsDigest;
      expect(await guest(first).start()).toBe("resumed");
      expect(read()).toBe("First");
      expect(transfers).toBe(4);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
