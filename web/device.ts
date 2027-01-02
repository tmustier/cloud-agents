import { adoptOldDrafts, adoptUnsentDrafts, saveDrafts } from "./draft.ts";
import { ownerSignal } from "./owner.ts";
import { isKept } from "./kept.ts";
import { isUnsent, namesIn } from "./unsent.ts";

const LASTING =
  /^(?:last-choice|appearance|beside|cloud-agents\.voice-prefs|cloud-agents\.desktop-touch-mode|notifications-declined|search-from-top|keyboard\/(?:\d+x\d+|real)|(?:folded|started|resting|last-project|last-repository)\/[\da-f]{8})$/;

export function markOf(text: string): string {
  let mark = 0x81_1c_9d_c5;
  for (const letter of text) {
    mark = Math.imul(mark ^ (letter.codePointAt(0) ?? 0), 0x01_00_01_93);
  }
  return (mark >>> 0).toString(16).padStart(8, "0");
}

export function tidyDevice(): void {
  adoptUnsentDrafts();
  adoptOldDrafts();
  for (const name of namesIn(localStorage)) {
    if (!LASTING.test(name) && !isKept(name) && !isUnsent(name)) {
      localStorage.removeItem(name);
    }
  }
  saveDrafts();
  const options = { signal: ownerSignal };
  document.addEventListener("visibilitychange", saveDrafts, options);
  window.addEventListener("pagehide", saveDrafts, options);
  window.addEventListener("online", saveDrafts, options);
}
