import { scrolledAway } from "./cut-off-box.ts";
import { keyboardTop } from "./keyboard-top.ts";
import { outOfReach } from "./layout-controls.ts";

const WRITTEN =
  "textarea, [contenteditable='true'], input:not([type]), input:is([type='text'], [type='search'], [type='email'], [type='url'], [type='tel'], [type='number'], [type='password'])";

// agent-default (not a user rule): 2027-01-01 — longer than the page waits before it scrolls a field into sight.
const QUIET = 350;
const TIMEOUT = 8000;
// agent-default (not a user rule): 2027-01-01 — of a field of several lines, about the one that is written.
const LINE = 24;
// How far above its end the live page of the preview has its field.
const FIELD_IN_FRAME = 45;

type Span = { top: number; bottom: number };

/** A frame of another origin can't be asked, but says where in it something is written. */
let inFrame: Span | undefined;
export function hearFrames(): void {
  window.addEventListener(
    "message",
    ({ data }: MessageEvent<Partial<Span> & { kind?: string }>) => {
      if (data.kind === "written") {
        const { top, bottom } = data;
        inFrame = top === undefined || bottom === undefined ? undefined : { top, bottom };
      }
    },
  );
}

const keyboardAt = () => keyboardTop();

/** What lies over all else, which alone hears a finger. */
const onTop = () =>
  [...document.querySelectorAll("dialog:modal, :popover-open:not(.turn-to-write)")].at(-1);

export const writable = (): Array<HTMLElement> =>
  [
    ...(onTop() ?? document).querySelectorAll<HTMLElement>(`${WRITTEN}, .made > iframe.live-page`),
  ].filter(
    (field) =>
      field.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      field.offsetWidth > 1 &&
      !field.matches(":disabled, [readonly], .keyboard-hold") &&
      field.closest("[inert], [data-base-ui-inert], [aria-hidden=true]") === null,
  );

const WRITTEN_IN = `:is(${WRITTEN}):focus:not(.keyboard-hold)`;
function writtenIn(): HTMLElement | undefined {
  const field = document.querySelector<HTMLElement>(WRITTEN_IN);
  if (field !== null || inFrame === undefined) {
    return field ?? undefined;
  }
  // An `iframe` that holds the focus is no `:focus`.
  const { activeElement } = document;
  return [...document.querySelectorAll("iframe")].find((one) => one === activeElement);
}

export const isWriting = () => writtenIn() !== undefined;

function spanOf(field: HTMLElement): Span {
  const { top, bottom } = field.getBoundingClientRect();
  if (field.localName === "iframe" && inFrame !== undefined) {
    return { top: top + inFrame.top, bottom: top + inFrame.bottom };
  }
  const selection = getSelection();
  const caret =
    field.isContentEditable && selection?.rangeCount
      ? selection.getRangeAt(0).getBoundingClientRect()
      : undefined;
  return caret !== undefined && caret.height > 0 ? caret : { top, bottom };
}

const nameOf = (field: HTMLElement): string =>
  field.ariaLabel ??
  field.closest("label")?.textContent ??
  field.getAttribute("placeholder") ??
  field.className;

/** Also one that still waits for its delay, such as that of a Focus card, which goes back 400 ms after its field was left. */
const isToMove = () => document.getAnimations().some((one) => "transitionProperty" in one);

/** Waits until `isSo` holds and `of`, or else what is written in, stays where it is. */
async function settled(isSo: () => boolean, of?: HTMLElement): Promise<void> {
  let as = "";
  let since = performance.now();
  for (const until = since + TIMEOUT; performance.now() < until;) {
    const { top, bottom } = spanOf(of ?? writtenIn() ?? document.body);
    const now = `${top} ${bottom} ${keyboardAt()} ${isSo()}`;
    if (now !== as || !isSo()) {
      as = now;
      since = performance.now();
    } else if (performance.now() - since > QUIET) {
      return;
    }
    await new Promise((done) => {
      setTimeout(done, 40);
    });
  }
  throw new Error(`Never settled: ${as}`);
}

const isPartOf = (field: HTMLElement, hit: Element | null): boolean =>
  field.contains(hit) || hit?.closest("label")?.control === field;

function pressOn(field: HTMLElement) {
  const { left, bottom, width, height } = field.getBoundingClientRect();
  return {
    x: left + Math.min(width / 2, 60),
    y: field.localName === "iframe" ? bottom - FIELD_IN_FRAME : bottom - Math.min(height / 2, LINE),
  };
}

function isPressable(field: HTMLElement): boolean {
  const { x, y } = pressOn(field);
  return isPartOf(field, document.elementFromPoint(x, y));
}

/** Puts a field where the keyboard will come, as far as it scrolls that low, and says where a finger finds it. */
export async function aimAt(which: number): Promise<{ x: number; y: number; name: string }> {
  writtenIn()?.blur();
  await settled(
    () =>
      keyboardAt() >= innerHeight &&
      document.documentElement.style.getPropertyValue("--page-height") === "",
  );
  const field = writable()[which];
  if (field === undefined) {
    throw new Error("A field went away");
  }
  // What sticks to the end of a card covers what is scrolled there.
  const lowest = { behavior: "instant", block: "end" } as const;
  await settled(() => {
    field.scrollIntoView(lowest);
    if (!isPressable(field)) {
      field.scrollIntoView({ ...lowest, block: "center" });
    }
    return !isToMove();
  }, field);
  if (!isPressable(field)) {
    const { x, y } = pressOn(field);
    const hit = document.elementFromPoint(x, y)?.outerHTML.slice(0, 90);
    throw new Error(`A press on ${nameOf(field)} lands on ${hit}`);
  }
  return { ...pressOn(field), name: nameOf(field) };
}

/** In Safari on an iPhone on its side the keyboard would leave no line to write in: it stays away, and the page says why. */
export async function checkNotWritten(): Promise<Array<string>> {
  await settled(() => keyboardAt() >= innerHeight && !isWriting());
  const found = isWriting() || keyboardAt() < innerHeight ? ["The keyboard is up"] : [];
  const said = document.querySelector(".turn-to-write");
  const { top = -1, bottom = 0 } = said?.getBoundingClientRect() ?? {};
  return said?.matches(":popover-open") && top >= 0 && bottom <= innerHeight
    ? found
    : [...found, "Nothing says to turn it"];
}

/**
 * While something is written, its surface ends above the keyboard, all of the field is in sight or the line of a longer
 * one, and the rest of what that surface asks for can be scrolled into reach.
 */
export async function checkWritten(): Promise<Array<string>> {
  await settled(() => keyboardAt() < innerHeight);
  const field = writtenIn();
  if (field === undefined) {
    return ["Nothing is written in"];
  }
  const { top, bottom } = spanOf(field);
  const { left, width } = field.getBoundingClientRect();
  let shownFrom = 0;
  let shownTo = keyboardAt();
  for (let up = field.parentElement; up !== null && up !== document.body; up = up.parentElement) {
    const { overflowY, position } = getComputedStyle(up);
    if (overflowY !== "visible") {
      const around = up.getBoundingClientRect();
      shownFrom = Math.max(shownFrom, around.top);
      shownTo = Math.min(shownTo, around.bottom);
    }
    if (up.matches("dialog:modal, :popover-open") || position === "fixed") {
      break;
    }
  }
  const from = Math.max(top, shownFrom);
  const to = Math.min(bottom, shownTo);
  const needed = field.localName === "textarea" || field.isContentEditable ? LINE : Infinity;
  const found: Array<string> = [];
  if (to - from < Math.min(bottom - top, needed) - 1) {
    const [written, seen] = [
      [top, bottom],
      [shownFrom, shownTo],
    ].map((span) => span.map(Math.round).join("–"));
    found.push(`Written at ${written}, where ${seen} is in sight above ${keyboardAt()}`);
  } else {
    // agent-default (not a user rule): 2027-01-01 — inside the round ends of a field.
    for (const at of [from + 4, (from + to) / 2, to - 4]) {
      const hit = document.elementFromPoint(left + width / 2, at);
      if (!isPartOf(field, hit)) {
        found.push(`Written at ${Math.round(at)} under ${hit?.outerHTML.slice(0, 90)}`);
      }
    }
  }
  const away = scrolledAway();
  if (away !== null) {
    found.push(`Cut off: ${away}`);
  }
  const surface = field.closest("dialog, [role=dialog], :popover-open");
  const end = surface?.getBoundingClientRect().bottom ?? 0;
  if (end > keyboardAt() + 1) {
    found.push(`What it is on ends at ${Math.round(end)}, under the keyboard at ${keyboardAt()}`);
  }
  const asks = surface ?? field.closest("form");
  return asks === null ? found : [...found, ...outOfReach(asks)];
}
