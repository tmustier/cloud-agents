import skills from "../skills.json";
import type { Reply } from "./fixture";

/** The public skill descriptions and the case's own files, including reads staged in a fictional /tmp. */
export function fixtureFiles(project: (path: string) => Reply) {
  const files = new Map(
    skills.map(({ name, description }) => [
      `/opt/skills/${name}/SKILL.md`,
      `# ${name}\n${description}`,
    ]),
  );
  const read = (path: string): Reply => {
    const text = files.get(path);
    return text === undefined ? project(path) : { text };
  };
  const show = (command: string): Reply | undefined => {
    const match = /^(?:cat|head|tail|sed)\s+(.+)$/.exec(command);
    if (!match?.[1]) {
      return undefined;
    }
    const [raw = ""] = match[1].split(/\s*\|/);
    const [source = "", out] = raw.replaceAll(/["']/g, "").split(/\s*>\s*/);
    const paths = source
      .replace(/^-n\s+\d+(?:,\d+p)?\s+|^-\d+\s+/, "")
      .trim()
      .split(/\s+/);
    const results = paths.flatMap((path) => {
      const list = /^(.*)\{([\w,-]+)\}(.*)$/.exec(path);
      return list?.[2]
        ? list[2].split(",").map((item) => read(`${list[1]}${item}${list[3]}`))
        : [read(path)];
    });
    const text = results.map((result) => result.text).join("\n");
    if (results.some((result) => result.isError)) {
      return { text, isError: true };
    }
    if (out && /^\/tmp\/[\w.-]+$/.test(out)) {
      files.set(out, text);
      return { text: "" };
    }
    return { text };
  };
  return { read, show };
}

/** Keep the semicolons of quoted arguments, such as a Python row-count check, inside their command. */
export function commands(script: string): Array<string> {
  return script.match(/(?:[^"';&|\n]|"[^"]*"|'[^']*'|\|(?!\|)|&(?!&))+|&&|\|\||;|\n/g) ?? [];
}
