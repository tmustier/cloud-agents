import { useEffect, useState } from "react";
import type { AgentAsk, ShownFile } from "../clients/pi-roam/agent-row.ts";
import { filesIn } from "../clients/pi-roam/chat-model.ts";
import type { Made } from "../clients/pi-roam/chat-model.ts";
import type { PictureSize } from "../src/picture-size.ts";
import type { TimelineFile } from "../src/timeline.ts";
import { fileUrl } from "./api.ts";
import { fetchForOwner } from "./owner.ts";
import type { Item } from "./focus.ts";
import { onForget } from "./kept.ts";
import type { Place } from "./places.ts";
import { askedOf, hasShown } from "./shown.ts";
import { briefNow, readSinceAsked } from "./since-asked.ts";

/** A picture or a recording that this page has read. Only the page's memory has it: the Worker lets no browser keep one. */
export type Media = { url: string; size: PictureSize | undefined };

// agent-default (not a user rule): 2026-12-30 — how much of what agents sent stays in the page's memory.
const MOST_KEPT = 60_000_000;
// agent-default (not a user rule): 2026-12-30 — a larger file is only read when it is looked at, as it comes.
export const MOST_AHEAD = 8_000_000;
// agent-default (not a user rule): 2026-12-30 — how many cards in Focus have their pictures read before they are looked at.
const CARDS_AHEAD = 3;
// agent-default (not a user rule): 2026-12-30 — how many files are read ahead at the same time.
const AT_ONCE = 3;

type Kept = { media: Media; bytes: number; users: number; image: HTMLImageElement | undefined };

const held = new Map<string, Kept>();
const coming = new Map<string, Promise<Media | undefined>>();
const reading = new Set<Promise<Media | undefined>>();
let signedIn = 0;

export const mediaNow = (src: string): Media | undefined => held.get(src)?.media;

/** The address of a recording's still; undefined for a recording that was only just picked on this device. */
export const stillUrl = (src: string): string | undefined =>
  src.startsWith("blob:") ? undefined : `${src}${src.includes("?") ? "&" : "?"}as=still`;

function makeRoom(): void {
  let bytes = [...held.values()].reduce((sum, one) => sum + one.bytes, 0);
  for (const [src, one] of held) {
    if (bytes <= MOST_KEPT) {
      return;
    }
    if (one.users === 0) {
      bytes -= one.bytes;
      held.delete(src);
      URL.revokeObjectURL(one.media.url);
    }
  }
}

/** Takes ownership of an uploaded picture's preview until it is evicted or the owner signs out. */
export function keepUpload(
  src: string,
  url: string,
  bytes: number,
  { width, height }: TimelineFile,
): void {
  if (held.has(src) || coming.has(src)) {
    URL.revokeObjectURL(url);
    return;
  }
  const size = width === undefined || height === undefined ? undefined : { width, height };
  held.set(src, { media: { url, size }, bytes, users: 0, image: undefined });
  makeRoom();
}

async function read(src: string): Promise<Media | undefined> {
  const during = signedIn;
  const response = await fetchForOwner(src);
  if (!response.ok) {
    return undefined;
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  let image: HTMLImageElement | undefined;
  if (!blob.type.startsWith("video/")) {
    image = new Image();
    image.src = url;
    try {
      await image.decode();
    } catch {
      URL.revokeObjectURL(url);
      return undefined;
    }
  }
  if (during !== signedIn) {
    URL.revokeObjectURL(url);
    return undefined;
  }
  const size = image && { width: image.naturalWidth, height: image.naturalHeight };
  const media = { url, size };
  held.set(src, { media, bytes: blob.size, users: 0, image });
  makeRoom();
  return media;
}

/** Reads `src` into the page's memory; undefined when that fails, and then an element that asks for it says so. */
export function readMedia(src: string): Promise<Media | undefined> {
  const now = mediaNow(src);
  if (now !== undefined) {
    return Promise.resolve(now);
  }
  const underway = coming.get(src);
  if (underway !== undefined) {
    return underway;
  }
  const next = read(src)
    .catch(() => undefined)
    .finally(() => {
      if (coming.get(src) === next) {
        coming.delete(src);
      }
    });
  coming.set(src, next);
  return next;
}

/** Keeps `src` in memory for as long as an element draws it. */
export function useHeld(src: string, isDrawn: boolean): void {
  useEffect(() => {
    const kept = isDrawn ? held.get(src) : undefined;
    if (kept === undefined) {
      return undefined;
    }
    kept.users += 1;
    return () => {
      kept.users -= 1;
    };
  }, [src, isDrawn]);
}

/** Where to draw `src` from: this page's memory, or its own address, and nowhere yet while it is on its way here. */
export function useMedia(src: string): Media | undefined {
  const own = { url: src, size: undefined };
  const [media, setMedia] = useState(() => mediaNow(src) ?? (coming.has(src) ? undefined : own));
  useEffect(() => {
    let isLeft = false;
    // It can have arrived between the first drawing and now.
    void (coming.get(src) ?? Promise.resolve(mediaNow(src))).then((found) => {
      if (!isLeft) {
        setMedia((before) => before ?? found ?? { url: src, size: undefined });
      }
    });
    return () => {
      isLeft = true;
    };
  }, [src]);
  useHeld(src, media !== undefined && media.url !== src);
  return media;
}

async function readEachAhead(files: ReadonlySet<string>, signal: AbortSignal): Promise<void> {
  const done = [];
  for (const src of files) {
    while (!signal.aborted && !held.has(src) && !coming.has(src) && reading.size >= AT_ONCE) {
      await Promise.race(reading);
    }
    if (signal.aborted) {
      return;
    }
    if (!held.has(src)) {
      const read = readMedia(src);
      reading.add(read);
      done.push(read);
      void read.then(() => reading.delete(read));
    }
  }
  await Promise.all(done);
}

type Sent = Pick<TimelineFile | ShownFile, "id" | "contentType" | "size">;

/** What to read of `files` ahead: each still before any recording, as it is seen first. */
export function aheadOf(files: ReadonlyArray<Sent>, agent?: string): Array<string> {
  const isRecording = ({ contentType }: Sent) => contentType.startsWith("video/");
  const isSmall = ({ size }: Sent) => size <= MOST_AHEAD;
  const url = ({ id }: Sent) => fileUrl(id, agent);
  return [
    ...files.flatMap((file) =>
      isRecording(file)
        ? (stillUrl(url(file)) ?? [])
        : file.contentType.startsWith("image/") && isSmall(file)
          ? url(file)
          : [],
    ),
    ...files.flatMap((file) => (isRecording(file) && isSmall(file) ? url(file) : [])),
  ];
}

const madeFiles = (made: Made | undefined): Array<TimelineFile> => [
  ...(made?.changes ?? []).flatMap(({ before, after }) => [before, after]),
  ...(made?.files ?? []),
];

/** What a question shows, the agent's pick first, as that one is in the middle. */
function shownBy(ask: AgentAsk): Array<ShownFile> {
  const pick = ask.options.find(({ label }) => label === ask.pick)?.shows;
  return [...(pick === undefined ? [] : [pick]), ...filesIn(askedOf(ask))];
}

function filesOn({ agent, kind }: Item): Set<string> {
  const brief = briefNow(agent.id);
  const questions = kind === "questions" ? (agent.asks ?? []) : [];
  const sent =
    kind === "said" || kind === "result" || (kind === "questions" && !questions.some(hasShown));
  return new Set(
    aheadOf(
      [
        ...questions.flatMap(shownBy),
        ...(sent ? madeFiles(brief?.before) : []),
        ...(brief?.asked?.files ?? []),
        ...(sent ? madeFiles(brief?.made) : []),
      ],
      agent.access === undefined ? undefined : agent.id,
    ),
  );
}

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

/** Finishes the card in view before spending the connection on later cards. */
export async function readCards(
  cards: ReadonlyArray<Item>,
  inFocus: boolean,
  signal: AbortSignal,
): Promise<void> {
  for (const [index, card] of cards.entries()) {
    if (signal.aborted) {
      return;
    }
    if (card.kind === "missed") {
      continue;
    }
    const known = filesOn(card);
    const first = readEachAhead(known, signal);
    await readSinceAsked(card.agent, inFocus && index === 0);
    if (signal.aborted) {
      return;
    }
    const added = filesOn(card);
    for (const src of known) {
      added.delete(src);
    }
    await Promise.all([first, readEachAhead(added, signal)]);
  }
}

/** Has what the card `at` in Focus and those after it show ready before they are looked at. */
export function useMediaAhead(
  items: ReadonlyArray<Item>,
  place: Place | undefined,
  at?: string,
): void {
  const cards = cardsAhead(items, place, at);
  const key = cards.map((item) => `${item.key} ${item.agent.updatedAt}`).join("\n");
  useEffect(() => {
    if (!key) {
      return undefined;
    }
    let looking: AbortController | undefined;
    const stop = () => looking?.abort();
    const look = () => {
      stop();
      if (document.visibilityState === "visible") {
        looking = new AbortController();
        void readCards(cards, place === "focus", looking.signal);
      }
    };
    look();
    const forgets = onForget(stop);
    document.addEventListener("visibilitychange", look);
    return () => {
      stop();
      forgets.delete(stop);
      document.removeEventListener("visibilitychange", look);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `key` changes with what the cards show, and the list is new at each reading of it.
  }, [key, place]);
}

onForget(() => {
  signedIn += 1;
  coming.clear();
  reading.clear();
  for (const { media } of held.values()) {
    URL.revokeObjectURL(media.url);
  }
  held.clear();
});
