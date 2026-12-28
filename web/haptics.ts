// agent-default (not a user rule): 2026-12-28 — how long Android vibrates for a tap.
const TAP_MS = 10;

const touch = window.matchMedia("(pointer: coarse)");

/**
 * A `ref` that lets a phone tick when its button is tapped.
 *
 * iOS has no vibration for pages, only the tick of its own switch, and that only for a finger's tap on the switch
 * or its label: https://bugs.webkit.org/show_bug.cgi?id=309082. So a clear label with a hidden switch covers the
 * button. The switch's click is the one that presses the button: the label's own comes first and does not get
 * there, as a button that goes away with it would take the tick along. Either is a click the browser has already
 * acted on, so a button that submits a form goes without.
 */
export function ticks(button: HTMLButtonElement | null): (() => void) | undefined {
  if (button === null || !touch.matches || (button.type === "submit" && button.form !== null)) {
    return undefined;
  }
  if ("vibrate" in navigator) {
    const vibrate = () => navigator.vibrate(TAP_MS);
    button.addEventListener("click", vibrate);
    return () => button.removeEventListener("click", vibrate);
  }
  if (!("switch" in HTMLInputElement.prototype)) {
    return undefined;
  }
  const knob = document.createElement("input");
  knob.type = "checkbox";
  knob.setAttribute("switch", "");
  const label = document.createElement("label");
  label.className = "tick";
  label.ariaHidden = "true";
  label.append(knob);
  label.addEventListener("click", (event) => {
    if (event.target !== knob) {
      event.stopPropagation();
    }
  });
  button.append(label);
  return () => label.remove();
}
