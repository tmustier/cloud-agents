import { useEffect, useSyncExternalStore } from "react";
import type { Sharing } from "../src/sharing.ts";
import { api } from "./api.ts";
import type { Workspace } from "./api.ts";
import { storedWorkspace, storeWorkspace, wasBootedFresh } from "./kept.ts";

let known: Workspace | undefined = storedWorkspace();
let isAsked = known !== undefined && wasBootedFresh();
const listeners = new Set<() => void>();

/** Tells every screen what the workspace is now. */
export function keepWorkspace(workspace: Workspace): void {
  known = workspace;
  storeWorkspace(workspace);
  for (const listener of listeners) {
    listener();
  }
}

/** Who is signed in and who the other members are, read once; undefined until then. */
export function useWorkspace(): Workspace | undefined {
  useEffect(() => {
    if (!isAsked) {
      isAsked = true;
      api.workspace().then(keepWorkspace, () => {
        isAsked = false;
      });
    }
  }, []);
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
    about: "Everyone in the workspace can read it, its files and its changes.",
  },
  {
    sharing: "prompt",
    label: "Workspace can prompt",
    about: "Everyone in the workspace can also send it messages and stop a run.",
  },
];

/** What Amp says before it lets a workspace prompt a thread, and what "as you" reaches here. */
export const PROMPT_WARNING =
  "Everyone in the workspace will be able to read this thread and ask the agent to run commands and tools as you, at your cost. As you means with your sign-ins, connections and secrets, and it can read your other agents.";
