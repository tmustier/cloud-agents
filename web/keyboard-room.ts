// agent-default (not a user rule): 2026-12-30 — the part of the page that a keyboard on the glass takes at least. The bar that iOS shows alone, with a keyboard that has keys of its own, takes less.
const LEAST = 0.25;
// agent-default (not a user rule): 2026-12-30 — the part it is given while iOS hasn't reported the keyboard's height here yet.
const USUAL = 0.5;
// agent-default (not a user rule): 2027-01-01 — and on a wide page, of its width, on its side and upright: 498 of 1376 px on an iPad Pro, 408 of 1133 on an iPad mini, 403 of 1032 on a Pro held upright.
const USUAL_OF_WIDTH = { side: 0.365, upright: 0.4 };
// agent-default (not a user rule): 2027-01-01 — after a turn iOS counts the keyboard of the side before against the new page until it has turned too. A message box is cut off in less than 60 px; the least that a keyboard was seen to leave is 110.
const ROOM_TO_WRITE = 96;

export const LOW = 500;
const WIDE = 860;
// agent-default (not a user rule): 2027-01-01 — the part of it that an iPhone 18 Pro's keyboard leaves with a row of suggestions: 110 of 402 px. Without them it is 154.
const LEFT_ON_ITS_SIDE = 0.27;
// agent-default (not a user rule): 2027-01-01 — the least height to write in: a message box of one line is 48 px high.
const LEAST_TO_WRITE = 60;

// On an iPhone on its side, the browser's own bars take none of the height in an app from the Home Screen, 64 px in
// Safari, or 110 with several tabs.
const roomOnItsSide = (whole: number, bars: number): number =>
  Math.floor((whole + bars) * LEFT_ON_ITS_SIDE) - bars;

// In Safari, the keyboard of an iPhone on its side covers the whole page.
export const isRoomToWrite = (whole: number, bars: number): boolean =>
  roomOnItsSide(whole, bars) >= LEAST_TO_WRITE;

export type Told = {
  // An iPhone's keyboard lies over the page. Other devices make the page shorter, which then looks like a phone on
  // its side.
  isIPhone: boolean;
  width: number;
  whole: number;
  bars: number;
  // `visualViewport.height`.
  left: number;
  kept: number | undefined;
  hasRealKeys: boolean;
  wasTurned: boolean;
  // `document.hasFocus()`. Without it a field stays the `activeElement`, but no keyboard opens for it.
  hasFocus: boolean;
};

export type Room = {
  height: number | undefined;
  isOnGlass: boolean;
};

// iOS lays a page out underneath its keyboard, and only the visual viewport reports what is left, sometimes wrongly.
// Once the device has been turned, iOS can keep using the keyboard position of the other orientation until the app is
// closed: an iPhone then reported a keyboard as high as the screen, which leaves less than nothing, and another time
// only the bar above the keys, which leaves nearly all of it. Nothing else reports where the keyboard is, so iOS is
// trusted only as far as it agrees with the height kept from before. A phone on its side has always been turned and
// has no height to keep, so there its report isn't used at all. A turned device is only taken to have no on-screen
// keyboard once a key was pressed that isn't on one.
// Opening an iPhone Duo takes the focus from the app and closes the keyboard. Closed again, it reports -33,554,432;
// then there is a keyboard only where iOS reports that there can be one.
// https://bugs.webkit.org/show_bug.cgi?id=323322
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
