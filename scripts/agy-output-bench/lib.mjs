import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function rngOf(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = (list) => list[Math.floor(next() * list.length)];
  const hex = (n) => Array.from({ length: n }, () => "0123456789abcdef"[Math.floor(next() * 16)]).join("");
  const shuffle = (list) => {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
  return { next, int, pick, hex, shuffle };
}

export function write(dir, path, text, mode) {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, mode ? { mode } : undefined);
}

export function sh(dir, command, options = {}) {
  return execFileSync("bash", ["-c", command], {
    cwd: dir,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: options.timeout ?? 120_000,
    env: { ...process.env, ...(options.env ?? {}) },
  });
}

/** Runs a command and gives its exit code and output, whatever the code. */
export function run(dir, command, timeout = 120_000) {
  try {
    const out = execFileSync("bash", ["-c", `${command} 2>&1`], {
      cwd: dir,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      timeout,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    return { code: 0, out };
  } catch (error) {
    return { code: error.status ?? -1, out: String(error.stdout ?? "") + String(error.stderr ?? "") };
  }
}

export function hashTree(dir) {
  const hash = createHash("sha256");
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      if (name === "__pycache__") continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else hash.update(`${p}\n`).update(readFileSync(p));
    }
  };
  walk(dir);
  return hash.digest("hex");
}

export const FIRST = ["Ana", "Ben", "Chloé", "Dev", "Emeka", "Fatima", "Gus", "Hana", "Ivan", "Jia", "Kofi", "Lena", "Mateo", "Nia", "Omar", "Priya"];
export const LAST = ["Okafor", "Lindqvist", "Moreau", "Tanaka", "Haddad", "Novak", "Ferreira", "Kowalski", "Brennan", "Sato", "Mensah", "Varga", "Castillo", "Iyer", "Nakamura", "Osei"];
export const WORDS = "order invoice cart price stock ledger refund parcel route basket coupon vendor shipment quota tenant report export batch queue token session cache index shard replica webhook audit".split(" ");

/** The final line of the form `ANSWER: …`, or undefined. */
export function answerLine(text) {
  const lines = String(text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\**ANSWER:?\**:?\s*(.*)$/i.exec(lines[i].replace(/^[`>*\-\s]+/, ""));
    if (m) return m[1];
  }
  return undefined;
}

export const ANSWER_NOTE = "\n\nWhen you are done, end your reply with one line of the form `ANSWER: <your answer>`.";
