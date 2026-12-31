import { useEffect, useSyncExternalStore } from "react";

export type ColorScheme = "light" | "dark";
export type Appearance = ColorScheme | "system";

/** `index.html` reads it too, before the page is first drawn. */
const KEY = "appearance";
const darkDevice = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

export function appearanceNow(): Appearance {
  const kept = localStorage.getItem(KEY);
  return kept === "light" || kept === "dark" ? kept : "system";
}

function colorSchemeNow(): ColorScheme {
  const appearance = appearanceNow();
  return appearance === "system" ? (darkDevice.matches ? "dark" : "light") : appearance;
}

const PAPER = "#ffffff";
const DUSK = "#171930";
let isSkyAtTop = false;
let isOpening =
  document.getElementById("opening") !== null &&
  window.matchMedia("(display-mode: standalone)").matches;

function apply(): void {
  const appearance = appearanceNow();
  const root = document.documentElement;
  if (appearance === "system") {
    delete root.dataset["colorScheme"];
  } else {
    root.dataset["colorScheme"] = appearance;
  }
  // What the browser and the phone draw around the page.
  for (const meta of document.querySelectorAll<HTMLMetaElement>("meta[data-scheme]")) {
    const scheme = meta.dataset["scheme"];
    meta.media =
      appearance === "system"
        ? `(prefers-color-scheme: ${scheme})`
        : appearance === scheme
          ? "all"
          : "not all";
    if (scheme === "light") {
      meta.content = isSkyAtTop || isOpening ? DUSK : PAPER;
    }
  }
  for (const listener of listeners) {
    listener();
  }
}

export function setAppearance(appearance: Appearance): void {
  if (appearance === "system") {
    localStorage.removeItem(KEY);
  } else {
    localStorage.setItem(KEY, appearance);
  }
  apply();
}

/** Draws the page in the colours chosen on this device, here and in its other tabs. */
export function followAppearance(): void {
  apply();
  darkDevice.addEventListener("change", apply);
  window.addEventListener("storage", ({ key }) => {
    if (key === KEY || key === null) {
      apply();
    }
  });
  document.addEventListener(
    "opening-off",
    () => {
      isOpening = false;
      apply();
    },
    { once: true },
  );
}

/** By day the phone's bars are paper, and dusk while the sky is at the top of the page: on Focus and over the menu. */
export function useSkyAtTop(isAtTop: boolean): void {
  useEffect(() => {
    isSkyAtTop = isAtTop;
    apply();
  }, [isAtTop]);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useAppearance = (): Appearance => useSyncExternalStore(subscribe, appearanceNow);

/** The colours the page is drawn in, for what CSS doesn't reach. */
export const useColorScheme = (): ColorScheme => useSyncExternalStore(subscribe, colorSchemeNow);
