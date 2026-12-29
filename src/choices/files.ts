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
  files.set("/run/project/log", "Project checkout ready in /workspace.");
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
      .replace(/^(?:-[nc]\s+\d+(?:,\d+p)?|-\d+|-n)\s+/, "")
      .trim()
      .split(/\s+/);
    const results = paths.flatMap((path) => {
      const list = /^(.*)\{([\w,-]+)\}(.*)$/.exec(path);
      return list?.[2]
        ? list[2].split(",").map((item) => read(`${list[1]}${item}${list[3]}`))
        : [read(path)];
    });
    const text = excerpt(results.map((result) => result.text).join("\n"), command);
    if (results.some((result) => result.isError)) {
      return { text, isError: true };
    }
    if (out) {
      if (/^\/tmp\/[\w.-]+$/.test(out)) {
        files.set(out, text);
      }
      return { text: "" };
    }
    return { text };
  };
  return { read, show };
}

function excerpt(text: string, command: string): string {
  const match = /^(head|tail)\s+-(?:([nc])\s*)?(\d+)(?:\s|$)/.exec(command);
  if (!match) {
    return text;
  }
  const count = Number(match[3]);
  const start = match[1] === "head";
  if (match[2] === "c") {
    return start ? text.slice(0, count) : text.slice(Math.max(0, text.length - count));
  }
  const lines = text.split("\n");
  return (start ? lines.slice(0, count) : lines.slice(Math.max(0, lines.length - count))).join(
    "\n",
  );
}

export function shellParts(script: string): Array<string> {
  return (
    script.match(
      /[ \t]*python3? +-[ \t]*<<[ \t]*(["']?)(\w+)\1[ \t]*\n[\s\S]*?^\2(?=\n|$)|(?:[^"';&|\n]|"[^"]*"|'[^']*'|\|(?!\|)|&(?!&))+|&&|\|\||;|\n/gm,
    ) ?? []
  );
}

function workspace(line: string, last: Reply): Reply | undefined {
  const cmd = line.replaceAll(/["']/g, "");
  if (/^cd (?:-- )?(?:\/workspace|\.|\$\(git rev-parse --show-toplevel\))\/?$/.test(cmd)) {
    return { text: "" };
  }
  if (cmd === "pwd" || cmd === "git rev-parse --show-toplevel") {
    return { text: "/workspace" };
  }
  if (/^echo(?: (?:---.*|== .*|[\w ]*exit[= ]\$\?))?$/i.test(cmd)) {
    return { text: cmd.slice(5).replace("$?", last.isError ? "1" : "0") };
  }
  return undefined;
}

export function runScript(
  script: string,
  run: (line: string) => Reply,
  observe?: (text: string) => void,
): Reply {
  let last: Reply = { text: "" };
  let note: string | undefined;
  let skip = false;
  const output: Array<string> = [];
  for (const part of shellParts(script)) {
    if (part === "&&" || part === "||") {
      skip = part === "&&" ? !!last.isError : !last.isError;
      continue;
    }
    const trimmed = part.trim();
    if (!trimmed || part === ";") {
      continue;
    }
    if (skip) {
      skip = false;
      continue;
    }
    const pipe = /\s*\|\s*((?:head|tail)\s+-(?:[nc]\s*)?\d+)$/.exec(trimmed);
    const line = trimmed.slice(0, pipe?.index).replace(/\s+2>(?:&1|\/dev\/null)$/, "");
    const builtin = workspace(line, last);
    last = builtin ?? run(line);
    note ??= last.note;
    const text = pipe?.[1] ? excerpt(last.text, pipe[1]) : last.text;
    if (!builtin) {
      observe?.(text);
    }
    if (text) {
      output.push(text);
    }
  }
  return { ...last, text: output.join("\n"), ...(note && { note }) };
}
