// Puts the skills pinned in container/skills.json, and container/own-skills, into the container build context and lists
// them for the Worker.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parse } from "yaml";

const PINS = "container/skills.json";
const OWN = "container/own-skills";
const OUT = "container/skills";
const DONE = join(OUT, ".pins.json");
const pins = readFileSync(PINS, "utf8");

if (!existsSync(DONE) || readFileSync(DONE, "utf8") !== pins) {
  rmSync(OUT, { recursive: true, force: true });
  for (const { repo, commit, skills } of JSON.parse(pins)) {
    const clone = mkdtempSync(join(tmpdir(), "cloud-agents-skills-"));
    const git = (...args) => execFileSync("git", ["-C", clone, ...args], { stdio: "ignore" });
    try {
      git("init");
      git("fetch", "--depth", "1", repo, commit);
      git("checkout", "FETCH_HEAD");
      for (const skill of skills) {
        cpSync(join(clone, skill), join(OUT, basename(skill)), { recursive: true });
      }
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  }
  writeFileSync(DONE, pins);
}

const own = readdirSync(OWN);
for (const name of own) {
  rmSync(join(OUT, name), { recursive: true, force: true });
  cpSync(join(OWN, name), join(OUT, name), { recursive: true });
}

const list = JSON.parse(pins)
  .flatMap(({ skills }) => skills.map((skill) => basename(skill)))
  .concat(own)
  .map((name) => {
    const [, head] = /^---\n([\s\S]*?)\n---/.exec(
      readFileSync(join(OUT, name, "SKILL.md"), "utf8"),
    );
    return { name, description: parse(head).description };
  });
writeFileSync("src/skills.json", `${JSON.stringify(list, undefined, 2)}\n`);
console.log(`${OUT} ready: ${list.map(({ name }) => name).join(", ")}`);
