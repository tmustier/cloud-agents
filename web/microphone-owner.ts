import { useCallback, useLayoutEffect } from "react";
import type { RefObject } from "react";
import { onForget } from "./kept.ts";

type Place = RefObject<HTMLElement | null>;
type Owner = { place: Place; stop: () => void };
let current: Owner | undefined;
let signedIn = new AbortController();

onForget(() => {
  signedIn.abort();
  current?.stop();
  signedIn = new AbortController();
});

/** The lifetime of the person making a recording, including while the last audio arrives after stopping. */
export const recordingOwner = (): AbortSignal => signedIn.signal;

type When = "call" | "recording" | "handoff";

/** Owns capture while `place` shows its controls. Calls can also continue in another tab. */
export function useMicrophoneOwner(place: Place) {
  useLayoutEffect(
    () => () => {
      if (current?.place === place) {
        current.stop();
      }
    },
    [place],
  );
  return useCallback((when: When, lost: () => void) => own(place, when, lost), [place]);
}

const shown = (at: HTMLElement | null) =>
  at !== null &&
  at.isConnected &&
  at.closest('[inert], [data-base-ui-inert], [aria-hidden="true"], [data-menu]') === null &&
  document.querySelector("dialog:modal") === null &&
  at.checkVisibility({ visibilityProperty: true });

function own(place: Place, kind: When, onLost: () => void) {
  if ((kind !== "handoff" && document.hidden) || !shown(place.current)) {
    return undefined;
  }
  current?.stop();
  const watching = new AbortController();
  const { signal } = watching;
  const check = () => {
    if ((kind === "recording" && document.hidden) || !shown(place.current)) {
      owner.stop();
    }
  };
  const observer = new MutationObserver((changes) => {
    if (
      changes.some(({ target }) => target.nodeName === "DIALOG" || target.contains(place.current))
    ) {
      check();
    }
  });
  const release = () => {
    watching.abort();
    observer.disconnect();
    if (current === owner) {
      current = undefined;
    }
  };
  const owner: Owner = {
    place,
    stop() {
      release();
      onLost();
    },
  };
  current = owner;
  observer.observe(document, {
    subtree: true,
    attributeFilter: [
      "inert",
      "data-base-ui-inert",
      "aria-hidden",
      "open",
      "data-menu",
      "data-beside",
      "data-inside",
    ],
  });
  window.addEventListener("pagehide", owner.stop, { signal });
  window.addEventListener("resize", check, { signal });
  document.addEventListener("visibilitychange", check, { signal });
  return release;
}
