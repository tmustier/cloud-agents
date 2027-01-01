// agent-default (not a user rule): 2026-12-30 — the part of the page that a keyboard on the glass takes at least. The bar that iOS shows alone, with a keyboard that has keys of its own, takes less.
const LEAST = 0.25;
// agent-default (not a user rule): 2026-12-30 — the part it is given while iOS has never said how high it is here.
const USUAL = 0.5;
// agent-default (not a user rule): 2027-01-01 — and on a wide page, of its width, on its side and upright: 498 of 1376 px on an iPad Pro, 408 of 1133 on an iPad mini, 403 of 1032 on a Pro held upright.
const USUAL_OF_WIDTH = { side: 0.365, upright: 0.4 };
// agent-default (not a user rule): 2027-01-01 — after a turn iOS counts the keyboard of the side before against the new page until it has turned too. A message box is cut off in less than 60 px; the least that a keyboard was seen to leave is 110.
const ROOM_TO_WRITE = 96;

/** A phone on its side, and a page with room for two panes: `ONE_PANE` in web/panes.ts. */
export const LOW = 500;
const WIDE = 860;
// agent-default (not a user rule): 2027-01-01 — the part of it that an iPhone 18 Pro's keyboard leaves with a row of suggestions: 110 of 402 px. Without them it is 154.
const LEFT_ON_ITS_SIDE = 0.27;
// agent-default (not a user rule): 2027-01-01 — the least height to write in: a message box of one line is 48 px high.
const LEAST_TO_WRITE = 60;

/**
 * How high the top of an iPhone's page is above its keyboard, on its side, for a page as high as `whole` below what a
 * browser takes for itself: nothing in an app from the Home Screen, in Safari 64 px, or 110 with several tabs.
 */
const roomOnItsSide = (whole: number, bars: number): number =>
  Math.floor((whole + bars) * LEFT_ON_ITS_SIDE) - bars;

/** Whether the keyboard of an iPhone on its side leaves a line to write in. In Safari it covers all of it. */
export const isRoomToWrite = (whole: number, bars: number): boolean =>
  roomOnItsSide(whole, bars) >= LEAST_TO_WRITE;

/** What a page knows of the keyboard while something is written in it. */
export type Told = {
  /** An iPhone, whose keyboard lies over the page. Others make the page lower, which then looks like one on its side. */
  isIPhone: boolean;
  width: number;
  /** The height of the page. */
  whole: number;
  /** What a browser takes of the height of an iPhone's screen on its side. */
  bars: number;
  /** What iOS says the keyboard leaves of it: `visualViewport.height`. */
  left: number;
  /** How high the keyboard was when iOS last said so for a second, in a visit in which the device had not been turned. */
  kept: number | undefined;
  /** A key was pressed that no keyboard on the glass has. */
  hasRealKeys: boolean;
  /** An iPhone or iPad was turned on its side or back since the app began. */
  wasTurned: boolean;
  /** `document.hasFocus()`. Without it a field stays the `activeElement`, but no keyboard comes for it. */
  hasFocus: boolean;
};

export type Room = {
  /** The height a page takes above the keyboard, or undefined for all of it. */
  height: number | undefined;
  /** iOS tells of a keyboard that can be on the glass. */
  isOnGlass: boolean;
};

/**
 * iOS lays a page out underneath its keyboard, and only its visual viewport says what is left, at times what
 * isn't so. Once the device was turned, iOS can go on counting with where the keyboard was on its other side, until
 * the app ends: an iPhone then took its keyboard for one as high as the screen, which leaves less than nothing, and
 * another time for the bar above the keys alone, which leaves nearly all. Nothing else tells a page where the keyboard
 * is, so iOS is believed only as far as it agrees with the height kept from before. A phone on its side has always been
 * turned, and has none to keep: there iOS isn't asked at all. That a turned device has no keyboard on the glass is only
 * believed once a key was pressed that isn't on one.
 *
 * An iPhone Duo that is opened takes the focus from the app and puts the keyboard away. Closed again it says
 * -33,554,432. Then there is a keyboard only where iOS tells of one that can be.
 * https://bugs.webkit.org/show_bug.cgi?id=323322
 */
export function roomAbove(told: Told): Room {
  const room = roomWithFocus(told);
  return told.hasFocus || room.isOnGlass ? room : { height: undefined, isOnGlass: false };
}

function roomWithFocus(told: Told): Room {
  const { isIPhone, width, whole, bars, left, kept, hasRealKeys, wasTurned } = told;
  if (isIPhone && whole < LOW && !hasRealKeys) {
    return { height: roomOnItsSide(whole, bars), isOnGlass: false };
  }
  const taken = whole - left;
  if (taken <= 0 && (hasRealKeys || !wasTurned)) {
    return { height: undefined, isOnGlass: false };
  }
  const usual =
    width < WIDE
      ? whole * USUAL
      : Math.ceil(width * USUAL_OF_WIDTH[width > whole ? "side" : "upright"]);
  const known = kept ?? (wasTurned ? usual : undefined);
  const hasRoom = left > (wasTurned ? ROOM_TO_WRITE : 0);
  if (taken >= whole * LEAST && hasRoom) {
    return { height: wasTurned ? whole - Math.max(taken, known ?? 0) : left, isOnGlass: true };
  }
  if (hasRoom && (hasRealKeys || known === undefined)) {
    return { height: left, isOnGlass: false };
  }
  return { height: whole - (known ?? usual), isOnGlass: false };
}
