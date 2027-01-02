import { useEffect, useSyncExternalStore } from "react";

export type ColorScheme = "light" | "dark";
export type Appearance = ColorScheme | "system";

const KEY = "appearance";
const darkDevice = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

export function appearanceNow(): Appearance {
  const kept = localStorage.getItem(KEY);
  return kept === "light" || kept === "dark" ? kept : "system";
}

export function colorSchemeNow(): ColorScheme {
  const appearance = appearanceNow();
  return appearance === "system" ? (darkDevice.matches ? "dark" : "light") : appearance;
}

const PAPER = "#ffffff";
const DUSK = "#171930";
let isSkyAtTop = false;
let isOpening =
  document.getElementById("opening") !== null &&
  window.matchMedia("(display-mode: standalone)").matches;

let lastAppearance: Appearance | undefined;
let lastScheme: ColorScheme | undefined;

function apply(): void {
  const appearance = appearanceNow();
  const schemeNow = appearance === "system" ? (darkDevice.matches ? "dark" : "light") : appearance;
  const root = document.documentElement;
  if (appearance === "system") {
    if (root.dataset["colorScheme"] !== undefined) {
      delete root.dataset["colorScheme"];
    }
  } else if (root.dataset["colorScheme"] !== appearance) {
    root.dataset["colorScheme"] = appearance;
  }
  for (const meta of document.querySelectorAll<HTMLMetaElement>("meta[data-scheme]")) {
    const scheme = meta.dataset["scheme"];
    const nextMedia =
      appearance === "system"
        ? `(prefers-color-scheme: ${scheme})`
        : appearance === scheme
          ? "all"
          : "not all";
    if (meta.media !== nextMedia) {
      meta.media = nextMedia;
    }
    if (scheme === "light") {
      const nextContent = isSkyAtTop || isOpening ? DUSK : PAPER;
      if (meta.content !== nextContent) {
        meta.content = nextContent;
      }
    }
  }
  if (appearance !== lastAppearance || schemeNow !== lastScheme) {
    lastAppearance = appearance;
    lastScheme = schemeNow;
    for (const listener of listeners) {
      listener();
    }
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

export const useColorScheme = (): ColorScheme => useSyncExternalStore(subscribe, colorSchemeNow);
