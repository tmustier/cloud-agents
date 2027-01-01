import { useEffect } from "react";
import type { AgentAsk, ShownFile } from "../clients/pi-roam/shared/agent-row.ts";
import { filesIn } from "../clients/pi-roam/shared/chat-model.ts";
import type { Made } from "../clients/pi-roam/shared/chat-model.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { fileUrl } from "./api.ts";
import { hasBrief } from "./focus.ts";
import type { Item } from "./focus.ts";
import { onForget } from "./kept.ts";
import {
  hearMediaClaim,
  hearSeen,
  mediaNow,
  readMedia,
  seenComing,
  stillUrl,
  thumbUrl,
} from "./media.ts";
import type { Place } from "./places.ts";
import { askedOf, hasShown } from "./shown.ts";
import { briefNow, readSinceAsked } from "./since-asked.ts";

// agent-default (not a user rule): 2026-12-30 — how many cards in Focus have their summaries read before they are looked at.
const CARDS_AHEAD = 3;
// agent-default (not a user rule): 2026-12-30 — a larger picture is only read when it is looked at.
const MOST_AHEAD = 8_000_000;
// agent-default (not a user rule): 2026-12-30 — how long nothing in view has been loading before the next card's pictures are read.
const QUIET_MS = 300;
// agent-default (not a user rule): 2026-12-30 — how long a card that was swiped to has to take over a picture on its way.
const TAKE_OVER_MS = 1000;

export function cardsAhead(
  items: ReadonlyArray<Item>,
  place: Place | undefined,
  at?: string,
): ReadonlyArray<Item> {
  if (place !== "focus") {
    return place === "threads" ? items.slice(0, 1) : [];
  }
  const from = Math.max(
    items.findIndex(({ key }) => key === at),
    0,
  );
  return items.slice(from, from + CARDS_AHEAD);
}

type Sent = Pick<TimelineFile | ShownFile, "id" | "contentType" | "size">;

const madeFiles = (made: Made | undefined): Array<TimelineFile> => [
  ...(made?.changes ?? []).flatMap(({ before, after }) => [before, after]),
  ...(made?.files ?? []),
];

/** What a question shows, the agent's pick first, as that one is in the middle. */
function shownBy(ask: AgentAsk): Array<ShownFile> {
  const pick = ask.options.find(({ label }) => label === ask.pick)?.shows;
  return [...(pick === undefined ? [] : [pick]), ...filesIn(askedOf(ask))];
}

/** The addresses of a card's pictures and of the stills of its recordings, in the order they are seen. */
export function picturesOn({ agent, kind }: Item): Array<string> {
  const brief = briefNow(agent.id);
  const questions = kind === "questions" ? (agent.asks ?? []) : [];
  const sent =
    kind === "said" || kind === "result" || (kind === "questions" && !questions.some(hasShown));
  const files: Array<Sent> = [
    ...questions.flatMap(shownBy),
    ...(sent ? madeFiles(brief?.before) : []),
    ...(brief?.asked?.files ?? []),
    ...(sent ? madeFiles(brief?.made) : []),
  ];
  const pictures = files.flatMap(({ id, contentType, size }) => {
    const url = fileUrl(id, agent.access === undefined ? undefined : agent.id);
    return contentType.startsWith("video/")
      ? (stillUrl(url) ?? [])
      : contentType.startsWith("image/") && size <= MOST_AHEAD
        ? url
        : [];
  });
  return [...new Set(pictures)];
}

/** The thumbnail addresses of a card's pictures (and video stills) that Focus displays. */
export const thumbsOn = (item: Item): Array<string> =>
  picturesOn(item).map((url) => thumbUrl(url, "thumb"));

/** Whether something in view loads or plays, which then has the connection to itself. */
const isBusy = (): boolean =>
  seenComing() > 0 || [...document.querySelectorAll("video")].some(({ paused }) => !paused);

/** Calls `tell` when something in view starts or stops loading or playing. */
function hearBusy(tell: () => void): () => void {
  const left = new AbortController();
  for (const type of ["play", "pause", "ended"]) {
    document.addEventListener(type, tell, { capture: true, signal: left.signal });
  }
  const unhear = hearSeen(tell);
  return () => {
    left.abort();
    unhear();
  };
}

/** Resolves once nothing in view has loaded or played for a moment, or `signal` aborts. */
function quiet(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      clearTimeout(timer);
      unhear();
      signal.removeEventListener("abort", done);
      resolve();
    };
    const wait = () => {
      clearTimeout(timer);
      if (!isBusy()) {
        timer = setTimeout(done, QUIET_MS);
      }
    };
    const unhear = hearBusy(wait);
    signal.addEventListener("abort", done);
    if (signal.aborted) {
      done();
    } else {
      wait();
    }
  });
}

export type AheadPictureState =
  | { readonly phase: "idle" }
  | { readonly phase: "reading"; readonly src: string; readonly stop: AbortController }
  | {
      readonly phase: "handing_over";
      readonly src: string;
      readonly stop: AbortController;
      readonly timer: ReturnType<typeof setTimeout>;
    };

let aheadState: AheadPictureState = { phase: "idle" };

export const aheadPicturePhase = (): AheadPictureState["phase"] => aheadState.phase;

function abortAhead(): void {
  const current = aheadState;
  aheadState = { phase: "idle" };
  if (current.phase === "handing_over") {
    clearTimeout(current.timer);
    current.stop.abort();
  } else if (current.phase === "reading") {
    current.stop.abort();
  }
}

hearMediaClaim((src) => {
  if (aheadState.phase === "handing_over" && aheadState.src === src) {
    abortAhead();
  }
});

onForget(abortAhead);

/** Ends the picture read ahead, unless it is one of `pictures`: then a card that shows it now has a moment to take it over. */
export function handOver(pictures: ReadonlyArray<string>): void {
  if (aheadState.phase === "idle") {
    return;
  }
  const { src, stop } = aheadState;
  if (aheadState.phase === "handing_over") {
    clearTimeout(aheadState.timer);
  }
  if (pictures.includes(src)) {
    const timer = setTimeout(() => {
      if (aheadState.phase === "handing_over" && aheadState.stop === stop) {
        aheadState = { phase: "idle" };
        stop.abort();
      }
    }, TAKE_OVER_MS);
    aheadState = { phase: "handing_over", src, stop, timer };
  } else {
    aheadState = { phase: "idle" };
    stop.abort();
  }
}

function giveWay(): void {
  if (isBusy()) {
    abortAhead();
  }
}

function finishAhead(stop: AbortController): void {
  if (aheadState.phase !== "idle" && aheadState.stop === stop) {
    if (aheadState.phase === "handing_over") {
      clearTimeout(aheadState.timer);
    }
    aheadState = { phase: "idle" };
  }
}

/** Reads `pictures` one at a time while nothing in view needs the connection. `signal` ends it after the one underway. */
export async function readAhead(
  pictures: ReadonlyArray<string>,
  signal: AbortSignal,
): Promise<void> {
  const unhear = hearBusy(giveWay);
  try {
    for (const src of pictures) {
      let wasStopped = true;
      while (wasStopped && mediaNow(src) === undefined) {
        await quiet(signal);
        if (signal.aborted) {
          return;
        }
        const stop = new AbortController();
        aheadState = { phase: "reading", src, stop };
        await readMedia(src, stop.signal);
        wasStopped = stop.signal.aborted;
        finishAhead(stop);
      }
    }
  } finally {
    unhear();
  }
}

/** Reads what the cards say, and the chat of the current one. */
export async function readCards(
  cards: ReadonlyArray<Item>,
  inFocus: boolean,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) {
    return;
  }
  const [first, ...rest] = cards;
  if (first !== undefined && hasBrief(first)) {
    await readSinceAsked(first.agent, inFocus);
  }
  if (signal.aborted || rest.length === 0) {
    return;
  }
  await Promise.all(
    rest.map((card) => (hasBrief(card) ? readSinceAsked(card.agent, false) : Promise.resolve())),
  );
}

/** Has what the card `at` in Focus and those after it say ready before they are looked at, and the pictures of the next. */
export function useCardsAhead(
  items: ReadonlyArray<Item>,
  place: Place | undefined,
  at?: string,
): void {
  const cards = place === "focus" ? cardsAhead(items, place, at) : items.slice(0, 1);
  const key = cards.map((item) => `${item.key} ${item.agent.updatedAt}`).join("\n");
  useEffect(() => {
    if (!key) {
      handOver([]);
      return undefined;
    }
    let looking: AbortController | undefined;
    const stop = () => looking?.abort();
    const read = async () => {
      stop();
      if (document.visibilityState !== "visible") {
        abortAhead();
        return;
      }
      const { signal } = (looking = new AbortController());
      const inFocus = place === "focus";
      handOver(inFocus ? cards.slice(0, 2).flatMap(thumbsOn) : []);
      const [first, next, ...tail] = cards;
      if (first !== undefined && hasBrief(first)) {
        await readSinceAsked(first.agent, inFocus);
      }
      if (signal.aborted) {
        return;
      }
      const nextRead =
        next !== undefined && hasBrief(next)
          ? readSinceAsked(next.agent, false).then(() =>
              inFocus && !signal.aborted ? readAhead(thumbsOn(next), signal) : undefined,
            )
          : Promise.resolve();
      const tailReads = tail.map((card) =>
        hasBrief(card) ? readSinceAsked(card.agent, false) : Promise.resolve(),
      );
      await Promise.all([nextRead, ...tailReads]);
    };
    const look = () => void read();
    look();
    const unsubscribe = onForget(stop);
    document.addEventListener("visibilitychange", look);
    return () => {
      stop();
      unsubscribe();
      document.removeEventListener("visibilitychange", look);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `key` changes with what the cards show, and the list is new at each reading of it.
  }, [key, place]);
}
