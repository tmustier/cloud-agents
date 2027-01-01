import { useEffect } from "react";
import { isChanging } from "./api.ts";
import { keepPlace } from "./focus-place.ts";
import { WRITTEN } from "./keyboard.ts";
import { fetchForOwner } from "./owner.ts";
import { liveCall } from "./live-call.ts";
import { scriptIn } from "./page-script.ts";

const mine = document.querySelector('script[src^="/assets/"]')?.getAttribute("src") ?? undefined;

/** The service worker answers this once it has all of a newer page, so that loading that one takes no connection. */
async function isNewerOut(): Promise<boolean> {
  if (mine === undefined) {
    return false;
  }
  try {
    const answer = await fetchForOwner("/", { cache: "no-store" });
    const newest = answer.ok ? scriptIn(await answer.text()) : undefined;
    return newest !== undefined && newest !== mine;
  } catch {
    // Offline: the next time will do.
    return false;
  }
}

function load(): void {
  keepPlace();
  location.reload();
}

/** Loads the page again if the Worker has a newer one, as a release takes away the parts an older page still has to load. */
export async function loadNewest(): Promise<void> {
  if (await isNewerOut()) {
    load();
  }
}

// agent-default (not a user rule): 2026-12-29 — how far from the start and the end of a screen its reader has a place to lose.
const AT_EDGE = 60;

const all = <T extends Element>(selector: string): Array<T> => [
  ...document.querySelectorAll<T>(selector),
];

/** An email in its card is written in once its owner changed it. */
const isTheirs = (field: Element): boolean => field.closest("[data-as-asked]") === null;

const isAnyWritten = (): boolean =>
  all<HTMLInputElement | HTMLTextAreaElement>(
    "textarea, input:not([type=checkbox], [type=radio], [type=range])",
  ).some((field) => field.value !== "" && isTheirs(field)) ||
  all("[contenteditable]").some(
    (field) => (field.textContent ?? "").trim() !== "" && isTheirs(field),
  );

const isReadHalfway = (scroller: Element): boolean =>
  scroller.checkVisibility({ visibilityProperty: true }) &&
  scroller.scrollTop > AT_EDGE &&
  scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > AT_EDGE;

const isPlaying = (media: HTMLMediaElement): boolean => !media.paused;

/** Whether loading the page again would take something from its reader: a call, a form, an app, their place in a text. */
function isInUse(): boolean {
  return (
    isChanging() ||
    liveCall.view() !== undefined ||
    ("speechSynthesis" in window && speechSynthesis.speaking) ||
    all("dialog[open], [role=dialog], [role=alertdialog], .voice, .dictation").length > 0 ||
    all("iframe").some((frame) => frame.checkVisibility({ visibilityProperty: true })) ||
    document.activeElement?.matches(WRITTEN) === true ||
    isAnyWritten() ||
    all<HTMLMediaElement>("audio, video").some(isPlaying) ||
    all(".scroll, .focus-card > .what").some(isReadHalfway)
  );
}

/**
 * Loads a newer page as its reader opens this one or comes back to it, before they do anything and only if they lose
 * nothing. Who presses before the answer is there gets it as they next come back, at once.
 */
export function useNewest(): void {
  useEffect(() => {
    let back: AbortController | undefined;
    let isOut = false;
    const look = async () => {
      back?.abort();
      if (document.visibilityState !== "visible") {
        return;
      }
      if (isOut && !isInUse()) {
        load();
        return;
      }
      const looking = new AbortController();
      back = looking;
      const { signal } = looking;
      for (const type of ["pointerdown", "keydown", "wheel"]) {
        window.addEventListener(type, () => looking.abort(), { signal, capture: true });
      }
      isOut ||= await isNewerOut();
      if (isOut && !signal.aborted && !isInUse()) {
        load();
      }
      looking.abort();
    };
    const again = () => void look();
    again();
    document.addEventListener("visibilitychange", again);
    return () => {
      back?.abort();
      document.removeEventListener("visibilitychange", again);
    };
  }, []);
}
