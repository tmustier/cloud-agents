import { blobNow } from "./media.ts";
import { checkOwner, fetchForOwner } from "./owner.ts";
import { useRef, useState } from "react";
import { isIPhoneOrIPad } from "./home-screen.tsx";
import { problemOf } from "./problem.ts";
import type { Problem } from "./problem.ts";

// agent-default (not a user rule): 2026-12-30 — how long the address of a saved file holds; Firefox reads it late.
const REVOKE_MS = 40_000;

/**
 * Hands `file` to the phone or the computer.
 *
 * On an iPhone, a download in an app on the Home Screen puts a black preview in place of the page, with no way back.
 * The share sheet saves too, and closes again.
 */
async function handOver(file: File): Promise<"done" | "needs another press"> {
  if (!isIPhoneOrIPad) {
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_MS);
    return "done";
  }
  const files = [file];
  if (!navigator.canShare({ files })) {
    throw new Error("iOS won’t save this kind of file from here.");
  }
  try {
    await navigator.share({ files });
  } catch (error) {
    const name = error instanceof Error ? error.name : undefined;
    // iOS opens the sheet only soon after a press, and a large file can take longer to read.
    if (name === "NotAllowedError") {
      return "needs another press";
    }
    if (name !== "AbortError") {
      throw error;
    }
  }
  return "done";
}

export async function fetchFile(url: string, name: string): Promise<File> {
  const kept = blobNow(url);
  if (kept !== undefined) {
    return new File([kept], name, { type: kept.type });
  }
  const response = await fetchForOwner(url);
  if (!response.ok) {
    throw new Error("This file couldn’t be loaded.");
  }
  const blob = await response.blob();
  return new File([blob], name, { type: blob.type });
}

export type Saving = {
  /** `ready`: the file is here, and iOS wants one more press for it. */
  state: "rests" | "reads" | "ready";
  problem: Problem | undefined;
  save: () => void;
};

/** Saves the file that `read` gets. */
export function useSaving(read: () => Promise<File>): Saving {
  const [state, setState] = useState<Saving["state"]>("rests");
  const [problem, setProblem] = useState<Problem>();
  const here = useRef<File>(undefined);
  const inFlight = useRef(false);
  const save = async () => {
    if (inFlight.current) {
      return;
    }
    inFlight.current = true;
    setProblem(undefined);
    try {
      if (here.current === undefined) {
        setState("reads");
        here.current = await read();
      }
      checkOwner();
      const isDone = (await handOver(here.current)) === "done";
      if (isDone) {
        here.current = undefined;
      }
      setState(isDone ? "rests" : "ready");
    } catch (error) {
      here.current = undefined;
      setState("rests");
      setProblem(problemOf(error));
    } finally {
      inFlight.current = false;
    }
  };
  return { state, problem, save: () => void save() };
}
