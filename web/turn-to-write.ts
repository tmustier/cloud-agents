// agent-default (not a user rule): 2027-01-01 — how long it says so.
const SHOWN_MS = 4000;

let said: HTMLElement | undefined;
let goes: ReturnType<typeof setTimeout> | undefined;

function hide(): void {
  clearTimeout(goes);
  said?.remove();
  said = undefined;
}

/** Says why a field on an iPhone on its side takes no writing. Over everything, as the field can be in a dialog. */
export function sayToTurn(): void {
  clearTimeout(goes);
  goes = setTimeout(hide, SHOWN_MS);
  if (said !== undefined) {
    return;
  }
  said = document.createElement("p");
  said.className = "toast turn-to-write";
  said.popover = "manual";
  said.role = "status";
  said.textContent = "Turn your iPhone upright to write";
  document.body.append(said);
  said.showPopover();
  window.addEventListener("orientationchange", hide, { once: true });
}
