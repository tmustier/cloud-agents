// agent-default (not a user rule): 2026-12-30 — the part of the page that a keyboard on the glass takes at least. The bar that iOS shows alone, with a keyboard that has keys of its own, takes less.
const LEAST = 0.25;
// agent-default (not a user rule): 2026-12-30 — the part it is given while iOS has never said how high it is here.
const USUAL = 0.5;
// agent-default (not a user rule): 2027-01-01 — after a turn iOS counts the keyboard of the side before against the new page until it has turned too. A message box is cut off in less than 60 px; the least that a keyboard was seen to leave is 110.
const ROOM_TO_WRITE = 96;

/** A phone on its side: `ONE_PANE` in web/panes.ts. */
export const LOW = 500;
// agent-default (not a user rule): 2027-01-01 — the part of it that an iPhone 18 Pro's keyboard leaves with a row of suggestions: 110 of 402 px. Without them it is 154.
const LEFT_ON_ITS_SIDE = 0.27;

/** What a page knows of the keyboard while something is written in it. */
export type Told = {
  /** An iPhone, whose keyboard lies over the page. Others make the page lower, which then looks like one on its side. */
  isIPhone: boolean;
  /** The height of the page. */
  whole: number;
  /** What iOS says the keyboard leaves of it: `visualViewport.height`. */
  left: number;
  /** How high the keyboard was when iOS last said so for a second, in a visit in which the device had not been turned. */
  kept: number | undefined;
  /** A key was pressed that no keyboard on the glass has. */
  hasRealKeys: boolean;
  /** The device was turned on its side or back since the app began. */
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
 * turned, and has none to keep: there iOS isn't asked at all.
 *
 * An iPhone Duo that is opened takes the focus from the app and puts the keyboard away. Closed again it says
 * -33,554,432. Then there is a keyboard only where iOS tells of one that can be.
 * https://bugs.webkit.org/show_bug.cgi?id=323322
 */
export function roomAbove(told: Told): Room {
  const room = roomWithFocus(told);
  return told.hasFocus || room.isOnGlass ? room : { height: undefined, isOnGlass: false };
}

function roomWithFocus({ isIPhone, whole, left, kept, hasRealKeys, wasTurned }: Told): Room {
  if (isIPhone && whole < LOW && !hasRealKeys) {
    return { height: Math.floor(whole * LEFT_ON_ITS_SIDE), isOnGlass: false };
  }
  const taken = whole - left;
  if (taken <= 0) {
    return { height: undefined, isOnGlass: false };
  }
  const known = kept ?? (isIPhone && wasTurned ? whole * USUAL : undefined);
  const hasRoom = left > (wasTurned ? ROOM_TO_WRITE : 0);
  if (taken >= whole * LEAST && hasRoom) {
    return { height: wasTurned ? whole - Math.max(taken, known ?? 0) : left, isOnGlass: true };
  }
  if (hasRoom && (hasRealKeys || known === undefined)) {
    return { height: left, isOnGlass: false };
  }
  return { height: whole - (known ?? whole * USUAL), isOnGlass: false };
}
