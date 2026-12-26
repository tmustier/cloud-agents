// agent-default (not a user rule): 2026-12-26 — how long the stand-in keeps the keyboard for the next screen's box.
const HOLD_MS = 2000;

const TOUCH = window.matchMedia("(pointer: coarse)");

/**
 * A phone opens its keyboard only for a field focused during a press, and the next screen focuses its box after the
 * press, once it has slid in. A hidden field takes the focus during the press; the box then takes it over with the
 * keyboard already open.
 */
export function holdKeyboard(): void {
  if (!TOUCH.matches) {
    return;
  }
  const stand = document.createElement("input");
  stand.className = "keyboard-hold";
  stand.tabIndex = -1;
  stand.setAttribute("aria-hidden", "true");
  document.body.append(stand);
  stand.addEventListener("blur", () => stand.remove(), { once: true });
  stand.focus({ preventScroll: true });
  setTimeout(() => stand.blur(), HOLD_MS);
}
