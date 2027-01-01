import { expect, it } from "vite-plus/test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHardware, parseUsage, READ_HARDWARE, sampleUsage } from "../src/sandbox-usage.ts";

it("reads the memory programs held apart from the file cache, and the disk used", () => {
  expect(parseUsage("peak 900\nanon 300\nfile 5000\noom 1\ndisk 4480270336\n")).toEqual({
    peakAnon: 900,
    anon: 300,
    file: 5000,
    oomKills: 1,
    diskUsed: 4_480_270_336,
  });
});

it("takes the memory held now as the peak while the sampler has not written one", () => {
  expect(parseUsage("peak 0\nanon 300\n")).toMatchObject({
    peakAnon: 300,
    oomKills: 0,
    diskUsed: 0,
  });
});

it("reads how long commands kept the CPUs busy", () => {
  expect(parseUsage("cpuFull 65\ncpuHalf 300\n")).toMatchObject({
    cpuFullSeconds: 65,
    cpuHalfSeconds: 300,
  });
});

const steps = (count: number, user: number, idle: number) =>
  Array.from({ length: count }, () => [user, idle] as const);

it.runIf(process.platform === "linux")(
  "counts CPU use only in spells of a minute, and only while a command runs",
  () => {
    const folder = mkdtempSync(join(tmpdir(), "sampler-"));
    const at = (name: string) => join(folder, name);
    const run = (taken: ReadonlyArray<readonly [user: number, idle: number]>) => {
      rmSync(at("busy"), { force: true });
      writeFileSync(at("stat"), "anon 10\n");
      const sampler = sampleUsage({
        peak: at("peak"),
        stat: at("stat"),
        times: at("times"),
        commands: at("commands/*/pid"),
        busy: at("busy"),
        seconds: 0,
      }).replace(") >/dev/null 2>&1 &", ")");
      const totals = taken.map((_, index) => {
        const upTo = taken.slice(0, index + 1);
        const sum = (of: 0 | 1) => upTo.reduce((all, step) => all + step[of], 1);
        return `cpu ${sum(0)} 0 0 ${sum(1)} 0 0 0 0 0 0`;
      });
      writeFileSync(at("all"), `${totals.join("\n")}\n`);
      const { status, stderr } = spawnSync("sh", [
        "-c",
        sampler.replace(
          "while :; do",
          `n=0; while :; do n=$((n + 1)); [ $n -le ${taken.length} ] || exit 0; sed -n "$n"p ${at("all")} > ${at("times")};`,
        ),
      ]);
      expect([status, String(stderr)]).toEqual([0, ""]);
      return existsSync(at("busy")) ? readFileSync(at("busy"), "utf8").trim() : undefined;
    };
    try {
      mkdirSync(at("commands/one"), { recursive: true });
      writeFileSync(at("commands/one/pid"), "1");
      const start = steps(1, 1, 1);
      expect(run([...start, ...steps(11, 95, 5)])).toBeUndefined();
      expect(run([...start, ...steps(14, 95, 5)])).toBe("70 70");
      expect(run([...start, ...steps(14, 60, 40)])).toBe("0 70");
      expect(run([...start, ...steps(12, 95, 5), ...steps(1, 0, 9), ...steps(12, 95, 5)])).toBe(
        "120 120",
      );
      writeFileSync(at("commands/one/exit"), "0");
      expect(run([...start, ...steps(14, 95, 5)])).toBeUndefined();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform === "linux")(
  "names this machine's processor, and no place outside Cloudflare",
  () => {
    const folder = mkdtempSync(join(tmpdir(), "hardware-"));
    try {
      const environ = join(folder, "environ");
      const read = (...variables: Array<string>) => {
        writeFileSync(environ, variables.map((one) => `${one}\0`).join(""));
        const script = READ_HARDWARE.replace("/proc/1/environ", environ);
        return parseHardware(execFileSync("sh", ["-c", script], { encoding: "utf8" }));
      };
      const name = /^model name\s*: (.+)$/m.exec(readFileSync("/proc/cpuinfo", "utf8"))?.[1];
      const cpu = name === undefined ? {} : { cpu: name };
      expect(read("HOME=/root", "PATH=/bin")).toEqual(cpu);
      expect(read("HOME=/root", "CLOUDFLARE_LOCATION=iad05", "PATH=/bin")).toEqual({
        ...cpu,
        location: "iad05",
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
    expect(parseHardware("cpu AMD EPYC 9965\nlocation iad05\n")).toEqual({
      cpu: "AMD EPYC 9965",
      location: "iad05",
    });
    expect(parseHardware("")).toEqual({});
  },
);
