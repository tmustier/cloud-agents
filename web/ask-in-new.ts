import { answers } from "./answers.ts";
import { newerDraft, returnToDraft, storedDraft, storeDraft } from "./draft.ts";
import { go, newIn } from "./hooks.ts";
import type { Problem } from "./problem.ts";

export async function askInNew(text: string, path = "/new"): Promise<void> {
  if (location.pathname === "/new") {
    returnToDraft("new", [text]);
    return;
  }
  await newerDraft("new").catch(() => undefined);
  const written = storedDraft("new");
  if (!written.some((part) => typeof part === "string" && part.includes(text))) {
    storeDraft("new", written.length === 0 ? [text] : [...written, `\n\n${text}`]);
  }
  go(path);
}

const OWN_REPO = /\/cloud-agents(?:-oss)?$/;

export function questionAbout({ text, showing, detail }: Problem, seen: Date): string {
  const shown = [text, showing].filter((part) => part !== undefined).join(" ");
  return [
    "What does this error mean, and what caused it? If it is a fault of cloud-agents, fix it.",
    `> ${shown}`,
    [
      `It was on ${location.origin}${location.pathname} at ${seen.toISOString()}.`,
      detail !== undefined && !shown.includes(detail) && `Underneath: ${detail}`,
    ]
      .filter((part) => part !== false)
      .join(" "),
  ].join("\n\n");
}

export function askAbout(problem: Problem, seen: Date): Promise<void> {
  const own = answers.projects
    .known()
    .value?.find(({ repo }) => repo !== undefined && OWN_REPO.test(repo));
  return askInNew(questionAbout(problem, seen), own && newIn(own.id));
}
