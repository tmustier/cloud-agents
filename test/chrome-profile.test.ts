import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { scheduler } from "node:timers/promises";
import { describe, it, expect, vi } from "vite-plus/test";
import { profileName, profileKey, SandboxProfile } from "../src/chrome-profile";
import type { MachineProcess } from "../src/sandbox-machine";

const script = join(import.meta.dirname, "..", "src", "chrome-profile.py");

describe("saved Chrome profiles", () => {
  it("uses per-owner, per-creation keys and Amp's names", () => {
    expect(["ab", "-", "work", "Trips-1", "bad/name", "a".repeat(33)].map(profileName)).toEqual([
      undefined,
      undefined,
      "work",
      "Trips-1",
      undefined,
      undefined,
    ]);
    const profile = { name: "work", id: "first" };
    expect(profileKey("ada", profile)).not.toBe(profileKey("grace", profile));
    expect(profileKey("ada", profile)).not.toBe(profileKey("ada", { ...profile, id: "second" }));
  });
  it("preserves site stores but excludes tabs, symlinks, journals and Cloudflare Access cookies even in free pages", () => {
    const dir = mkdtempSync(join(tmpdir(), "chrome-profile-"));
    try {
      const data = join(dir, "Default");
      mkdirSync(join(data, "Local Storage", "leveldb"), { recursive: true });
      writeFileSync(join(data, "Local Storage", "leveldb", "123.ldb"), "site-data");
      writeFileSync(join(data, "Sessions"), "private-tab");
      symlinkSync(join(data, "Sessions"), join(data, "Local Storage", "bad"));
      execFileSync("python3", [
        "-I",
        "-c",
        `import sqlite3,sys
with sqlite3.connect(sys.argv[1]) as db:
    db.execute('CREATE TABLE cookies(host_key TEXT,name TEXT,value TEXT)')
    db.executemany('INSERT INTO cookies VALUES(?,?,?)', [('example.org','login','test-only'),('example.org','CF_Authorization','private-app'),('team.cloudflareaccess.com','other','private-auth')])`,
        join(data, "Cookies"),
      ]);
      writeFileSync(join(data, "Cookies-journal.bak"), "private-journal");
      const archive = join(dir, "saved");
      execFileSync("python3", [
        "-I",
        "-c",
        `import sqlite3,sys,subprocess
with sqlite3.connect(sys.argv[1]) as locked:
    locked.execute("CREATE TABLE logins (origin TEXT)")
    locked.execute("BEGIN EXCLUSIVE")
    subprocess.run([sys.executable,"-I",sys.argv[2],"save",sys.argv[3],sys.argv[4]],check=True,timeout=5)`,
        join(data, "Login Data"),
        script,
        dir,
        archive,
      ]);
      const bytes = readFileSync(archive);
      expect(gunzipSync(bytes).includes("private-")).toBe(false);
      const restored = join(dir, "second");
      execFileSync("python3", ["-I", script, "restore", restored], { input: bytes });
      expect(readFileSync(join(restored, "Default", "Cookies")).includes("test-only")).toBe(true);
      expect(readFileSync(join(restored, "Default", "Preferences"), "utf8")).toContain(
        '"restore_on_startup":1',
      );
      expect(
        readFileSync(join(restored, "Default", "Local Storage", "leveldb", "123.ldb"), "utf8"),
      ).toBe("site-data");
      expect(existsSync(join(restored, "Default", "Local Storage", "bad"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("serializes and coalesces concurrent save(true) calls without racing uploads", async () => {
    const firstGate = Promise.withResolvers<void>();
    const secondGate = Promise.withResolvers<void>();
    let saves = 0;
    const notices: Array<string> = [];
    const empty = new ArrayBuffer(0);
    const makeProc = (
      stdoutBytes: ArrayBuffer = empty,
      stdoutStream: ReadableStream<Uint8Array> | null = null,
    ): MachineProcess => ({
      stdin: null,
      stdout: stdoutStream,
      stderr: null,
      exitCode: Promise.resolve(0),
      output: async () => ({ stdout: stdoutBytes, stderr: empty, exitCode: 0 }),
      kill: () => {},
    });
    const machine = {
      running: true,
      exec: vi.fn(async (args: Array<string>): Promise<MachineProcess> => {
        if (args[0] === "python3") {
          return makeProc(new TextEncoder().encode("42").buffer);
        }
        if (args[0] === "cat") {
          return makeProc(
            empty,
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new Uint8Array([1, 2, 3]));
                controller.close();
              },
            }),
          );
        }
        return makeProc();
      }),
    };

    const selected = { name: "work", id: "p1" };
    const profile = new SandboxProfile(
      machine,
      {
        selected: () => selected,
        load: async () => null,
        select: () => {},
        save: async () => {
          saves += 1;
          if (saves === 1) {
            await firstGate.promise;
          } else {
            await secondGate.promise;
          }
          return true;
        },
      },
      (notice) => notices.push(notice),
    );

    // Start a periodic save, then issue two concurrent stopping saves.
    const periodic = profile.save(false);
    expect(profile.phase).toEqual({ kind: "saving", stopping: false });
    const stopA = profile.save(true);
    const stopB = profile.save(true);

    firstGate.resolve();
    await periodic;
    expect(saves).toBe(1);

    // Wait a tick for the queued stopping save to enter upload.
    await scheduler.wait(10);
    expect(profile.phase).toEqual({ kind: "saving", stopping: true });
    expect(saves).toBe(2);

    // Another stopping save while stopping is already in flight joins it instead of running a third upload.
    const stopC = profile.save(true);
    secondGate.resolve();
    await Promise.all([stopA, stopB, stopC]);
    expect(saves).toBe(2);
    expect(profile.phase).toEqual({ kind: "idle" });
    expect(notices).toEqual([]);
  });
});
