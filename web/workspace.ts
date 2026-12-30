import { useEffect, useSyncExternalStore } from "react";
import type { Sharing } from "../src/sharing.ts";
import { answers } from "./answers.ts";
import type { Workspace } from "./api.ts";
import { onForget, storedWorkspace, storeWorkspace, wasBootedFresh } from "./kept.ts";
import { ownerSignal } from "./owner.ts";

let known: Workspace | undefined = storedWorkspace();
let isAsked = known !== undefined && wasBootedFresh();
const listeners = new Set<() => void>();

onForget(() => {
  known = undefined;
  for (const listener of listeners) {
    listener();
  }
});

answers.workspace.listen(() => {
  const { value, isWhole, problem } = answers.workspace.known();
  if (problem !== undefined) {
    isAsked = false;
  }
  if (!isWhole || value === undefined || value === known || ownerSignal.aborted) {
    return;
  }
  isAsked = true;
  known = value;
  storeWorkspace(value);
  for (const listener of listeners) {
    listener();
  }
});

/** Reads the workspace, once for each opening of the page and not if that brought it. */
export function askWorkspace(): void {
  if (!isAsked) {
    isAsked = true;
    void answers.workspace.look();
  }
}

/** Tells `heard` what the workspace is, now and whenever that changes. */
export function followWorkspace(heard: (workspace: Workspace | undefined) => void): void {
  listeners.add(() => heard(known));
  heard(known);
}

/** Who is signed in and who the other members are, read once; undefined until then. */
export function useWorkspace(): Workspace | undefined {
  useEffect(askWorkspace, []);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => known,
  );
}

/** What a member is called, or their id while the members are not known. */
export function nameIn(workspace: Workspace | undefined, owner: string | undefined): string {
  return (
    workspace?.members.find((member) => member.owner === owner)?.displayName ?? owner ?? "Someone"
  );
}

// agent-default (not a user rule): 2026-12-26 — sharing is not offered to someone alone in the workspace.
/** Whether there is anyone to share an agent with. */
export function hasOthers(workspace: Workspace | undefined): boolean {
  return (workspace?.members.filter((member) => !member.disabled).length ?? 0) > 1;
}

export const SHARING_CHOICES: ReadonlyArray<{ sharing: Sharing; label: string; about: string }> = [
  { sharing: "private", label: "Private", about: "Only you." },
  {
    sharing: "view",
    label: "Workspace can read",
    about: "Everyone can read it, its files and changes.",
  },
  {
    sharing: "prompt",
    label: "Workspace can prompt",
    about: "Everyone can also message it and stop it.",
  },
];

/** What Amp says before it lets a workspace prompt a thread, and what "as you" reaches here. */
export const PROMPT_WARNING =
  "Everyone in the workspace can ask shared agents to read your other agents and run commands with your sign-ins, connections and secrets, at your cost.";
