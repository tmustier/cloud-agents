import { useEffect } from "react";
import { OUTLINE } from "../src/cloud-shape.ts";
import { colorSchemeNow } from "./color-scheme.ts";
import { prefersReducedMotion } from "./held.tsx";

const SVG_NS = "http://www.w3.org/2000/svg";
const CLOUD_FILL = "#f6d9c9";
const CLOUD_RGB = "rgb(246, 217, 201)";
const DUSK = "#171930";

// agent-default (not a user rule): 2027-01-02 — flight and punch-through timings from the prototype Thomas approved, plus a 1 s cap waiting for a lazy screen.
const FLIGHT_MS = 440;
const BEHIND_RISE_MS = 320;
const BEHIND_TUCK_MS = 180;
const FLIGHT_EASING = "cubic-bezier(0.34, 1.32, 0.64, 1)";
const BACKDROP_DUSK_MS = 260;
const BACKDROP_LIGHT_MS = 280;
const STROKE_MS = 280;
const STROKE_DELAY_MS = 80;
const EYES_MS = 400;
const EXPAND_CLOUD_MS = 380;
const EXPAND_CUTOUT_MS = 400;
const EXPAND_RIM_MS = 360;
const REDUCED_MS = 220;
const LOADING_WAIT_MS = 1000;

type Look = { lookX: number; lookY: number };

type OpeningHome = {
  hideEl: HTMLElement;
  rect: DOMRect;
  behindEl: HTMLElement | null;
  isDusk: boolean;
  targetStroke: string | null;
  lookX: number;
  lookY: number;
};

function activeScreen(): HTMLElement | null {
  const main = document.querySelector<HTMLElement>("main");
  if (main === null) {
    return null;
  }
  if ("over" in main.dataset) {
    return main.querySelector<HTMLElement>(":scope > :is(.chat, .agent)");
  }
  return (
    main.querySelector<HTMLElement>(":scope > .place:not([data-under])") ??
    main.querySelector<HTMLElement>(":scope > :is(.chat, .agent)") ??
    main.querySelector<HTMLElement>(":scope > .list")
  );
}

function isInViewport(rect: DOMRect): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.top < window.innerHeight &&
    rect.right > 0 &&
    rect.left < window.innerWidth
  );
}

function targetStrokeOf(element: Element): string | null {
  const fluff = element.querySelector("path.fluff");
  if (fluff === null) {
    return null;
  }
  const stroke = getComputedStyle(fluff).stroke;
  if (stroke === "" || stroke === "none" || stroke === CLOUD_RGB) {
    return null;
  }
  return stroke;
}

function targetLookOf(element: HTMLElement): Look {
  const style = getComputedStyle(element);
  if (element.classList.contains("hero")) {
    const x = Number.parseFloat(style.getPropertyValue("--look-x")) || 0;
    const y = Number.parseFloat(style.getPropertyValue("--look-y")) || 0;
    return { lookX: x * 8, lookY: y * 5 };
  }
  if (element.classList.contains("peeking")) {
    const x = Number.parseFloat(style.getPropertyValue("--look-x")) || 0;
    const rawY = style.getPropertyValue("--look-y").trim();
    const y = rawY === "" ? 1 : Number.parseFloat(rawY) || 0;
    return { lookX: x * 10, lookY: y * 4 };
  }
  return { lookX: 0, lookY: 0 };
}

function findHome(): OpeningHome | null {
  const screen = activeScreen();
  if (screen === null) {
    return null;
  }
  const isDusk = screen.matches(".focus") || screen.querySelector(":scope > .focus") !== null;
  const candidate =
    screen.querySelector<HTMLElement>("[data-cloud-home]") ??
    screen.querySelector<HTMLElement>(".peeking") ??
    screen.querySelector<HTMLElement>(".poked");
  if (candidate === null) {
    return null;
  }
  if (candidate.classList.contains("peeking")) {
    candidate.dataset["fromOpening"] = "";
  }
  const target = candidate.querySelector("svg") ?? candidate;
  const rect = target.getBoundingClientRect();
  if (!isInViewport(rect)) {
    return null;
  }
  let behindEl: HTMLElement | null = null;
  if (candidate.getAttribute("data-cloud-home") === "behind") {
    behindEl = screen.querySelector<HTMLElement>(".focus-card:not([inert])");
  } else if (candidate.classList.contains("peeking")) {
    behindEl = candidate.parentElement?.querySelector<HTMLElement>(".setup") ?? null;
  }
  const { lookX, lookY } = targetLookOf(candidate);
  return {
    hideEl: candidate,
    rect,
    behindEl,
    isDusk,
    targetStroke: isDusk ? null : targetStrokeOf(candidate),
    lookX,
    lookY,
  };
}

function pinCloud(cloud: HTMLElement, fromRect: DOMRect, origin: string): void {
  cloud.style.removeProperty("transform");
  Object.assign(cloud.style, {
    position: "absolute",
    zIndex: "1",
    left: `${fromRect.left}px`,
    top: `${fromRect.top}px`,
    inlineSize: `${fromRect.width}px`,
    blockSize: `${fromRect.height}px`,
    margin: "0",
    transformOrigin: origin,
    pointerEvents: "none",
  });
}

function flyToHome(
  opening: HTMLElement,
  backdrop: HTMLElement | null,
  cloud: HTMLElement,
  fromRect: DOMRect,
  home: OpeningHome,
): void {
  home.hideEl.dataset["openingLanding"] = "";
  if (backdrop !== null) {
    backdrop.style.zIndex = "0";
  }
  pinCloud(cloud, fromRect, "0 0");

  backdrop?.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: home.isDusk ? BACKDROP_DUSK_MS : BACKDROP_LIGHT_MS,
    easing: "ease-out",
    fill: "forwards",
  });

  if (home.targetStroke !== null) {
    cloud
      .querySelector("path.fluff")
      ?.animate([{ stroke: CLOUD_FILL }, { stroke: home.targetStroke }], {
        duration: STROKE_MS,
        delay: STROKE_DELAY_MS,
        easing: "ease-out",
        fill: "forwards",
      });
  }

  cloud
    .querySelector(".look")
    ?.animate([{ translate: "6px -2px" }, { translate: `${home.lookX}px ${home.lookY}px` }], {
      duration: EYES_MS,
      easing: "ease-out",
      fill: "forwards",
    });

  const dx = home.rect.left - fromRect.left;
  const dy = home.rect.top - fromRect.top;
  const sx = home.rect.width / fromRect.width;
  const sy = home.rect.height / fromRect.height;

  const done = () => {
    delete home.hideEl.dataset["openingLanding"];
    opening.remove();
  };

  if (home.behindEl !== null) {
    const cardRect = home.behindEl.getBoundingClientRect();
    const tucked = Math.max(0, home.rect.bottom - cardRect.top);
    const lift = Math.min(tucked + 6, Math.max(0, home.rect.top - 8));

    // Phase 1: glide up to just above the card's top edge while the backdrop clears.
    const rise = cloud.animate(
      [
        { transform: "translate(0px, 0px) scale(1, 1)" },
        { transform: `translate(${dx}px, ${dy - lift}px) scale(${sx}, ${sy})` },
      ],
      { duration: BEHIND_RISE_MS, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
    );

    // Phase 2: clip #opening at the card's top edge with native overflow:hidden, then tuck behind it.
    rise.finished.then(() => {
      if (!opening.isConnected) {
        done();
        return;
      }
      if (backdrop !== null) {
        backdrop.style.display = "none";
      }
      const liveCardTop = home.behindEl?.getBoundingClientRect().top ?? cardRect.top;
      Object.assign(opening.style, {
        bottom: "auto",
        height: `${Math.max(0, liveCardTop)}px`,
        overflow: "hidden",
      });
      const tuck = cloud.animate(
        [
          { transform: `translate(${dx}px, ${dy - lift}px) scale(${sx}, ${sy})` },
          { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
        ],
        { duration: BEHIND_TUCK_MS, easing: "cubic-bezier(0.34, 1.2, 0.64, 1)", fill: "forwards" },
      );
      tuck.finished.then(done, done);
    }, done);
    return;
  }

  const flight = cloud.animate(
    [
      { transform: "translate(0px, 0px) scale(1, 1)" },
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
    ],
    { duration: FLIGHT_MS, easing: FLIGHT_EASING, fill: "forwards" },
  );
  flight.finished.then(done, done);
}

function buildCutout(fromRect: DOMRect, isDark: boolean): HTMLElement {
  const cutout = document.createElement("span");
  Object.assign(cutout.style, {
    position: "fixed",
    display: "block",
    left: `${fromRect.left}px`,
    top: `${fromRect.top}px`,
    inlineSize: `${fromRect.width}px`,
    blockSize: `${fromRect.height}px`,
    transformOrigin: "50% 50%",
    pointerEvents: "none",
    overflow: "visible",
  });
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "15 19 71 60");
  svg.setAttribute("aria-hidden", "true");
  Object.assign(svg.style, {
    display: "block",
    width: "100%",
    height: "100%",
    overflow: "visible",
  });
  const sheet = document.createElementNS(SVG_NS, "path");
  sheet.setAttribute("fill", DUSK);
  sheet.setAttribute("fill-rule", "evenodd");
  sheet.setAttribute("d", `M-2000 -2000H2100V2100H-2000Z ${OUTLINE}`);
  svg.append(sheet);
  if (isDark) {
    const rim = document.createElementNS(SVG_NS, "path");
    rim.setAttribute("class", "rim");
    rim.setAttribute("d", OUTLINE);
    rim.setAttribute("fill", "none");
    rim.setAttribute("stroke", CLOUD_FILL);
    rim.setAttribute("stroke-width", "0.9");
    rim.setAttribute("stroke-opacity", "0.45");
    svg.append(rim);
  }
  cutout.append(svg);
  return cutout;
}

function expandThrough(
  opening: HTMLElement,
  backdrop: HTMLElement | null,
  cloud: HTMLElement,
  fromRect: DOMRect,
): void {
  const isDark = colorSchemeNow() === "dark";
  const cutout = buildCutout(fromRect, isDark);
  opening.insertBefore(cutout, cloud);
  if (backdrop !== null) {
    backdrop.style.display = "none";
  }
  pinCloud(cloud, fromRect, "50% 50%");

  const cx = fromRect.left + fromRect.width / 2;
  const cy = fromRect.top + fromRect.height / 2;
  const maxDist = Math.hypot(
    Math.max(cx, window.innerWidth - cx),
    Math.max(cy, window.innerHeight - cy),
  );
  const clearScale = Math.max(14, Math.ceil(maxDist / (0.25 * fromRect.width)));
  const endScale = Math.ceil(clearScale * 1.28);

  cloud.animate(
    [
      { transform: "scale(1)", opacity: 1, offset: 0 },
      { transform: "scale(0.84)", opacity: 0, offset: 0.24 },
      { transform: "scale(0.84)", opacity: 0, offset: 1 },
    ],
    { duration: EXPAND_CLOUD_MS, easing: "ease-out", fill: "forwards" },
  );

  const zoom = cutout.animate(
    [
      { transform: "scale(1)", opacity: 1, offset: 0, easing: "ease-out" },
      {
        transform: "scale(0.84)",
        opacity: 1,
        offset: 0.22,
        easing: "cubic-bezier(0.65, 0, 0.85, 0.2)",
      },
      { transform: `scale(${clearScale})`, opacity: 1, offset: 0.88 },
      { transform: `scale(${endScale})`, opacity: 0, offset: 1 },
    ],
    { duration: EXPAND_CUTOUT_MS, fill: "forwards" },
  );

  cutout
    .querySelector(".rim")
    ?.animate(
      [{ strokeOpacity: 0.65 }, { strokeOpacity: 0.5, offset: 0.55 }, { strokeOpacity: 0 }],
      {
        duration: EXPAND_RIM_MS,
        fill: "forwards",
      },
    );

  const done = () => opening.remove();
  zoom.finished.then(done, done);
}

function launch(opening: HTMLElement): void {
  if ("off" in opening.dataset) {
    return;
  }
  const cloud = opening.querySelector<HTMLElement>(":scope > div");
  const backdrop = opening.querySelector<HTMLElement>(":scope > .opening-backdrop");
  const fromRect = cloud?.getBoundingClientRect();

  opening.dataset["off"] = "";
  document.dispatchEvent(new Event("opening-off"));

  if (cloud === null || fromRect === undefined || fromRect.width === 0 || fromRect.height === 0) {
    opening.remove();
    return;
  }

  if (prefersReducedMotion()) {
    const fade = opening.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: REDUCED_MS,
      easing: "ease-out",
      fill: "forwards",
    });
    const done = () => opening.remove();
    fade.finished.then(done, done);
    return;
  }

  const home = findHome();
  if (home !== null) {
    flyToHome(opening, backdrop, cloud, fromRect, home);
  } else {
    expandThrough(opening, backdrop, cloud, fromRect);
  }
}

export function useOpening(isReady: boolean): void {
  useEffect(() => {
    const opening = document.querySelector<HTMLElement>("#opening");
    if (!isReady || opening === null || "off" in opening.dataset) {
      return undefined;
    }
    if (getComputedStyle(opening).display === "none") {
      opening.dataset["off"] = "";
      document.dispatchEvent(new Event("opening-off"));
      opening.remove();
      return undefined;
    }

    let cancelled = false;
    let observer: MutationObserver | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frame1 = 0;
    let frame2 = 0;

    const cleanup = () => {
      cancelled = true;
      document.removeEventListener("opening-release", proceed);
      observer?.disconnect();
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      cancelAnimationFrame(frame1);
      cancelAnimationFrame(frame2);
    };

    // Wait two frames with a non-opaque backdrop so WebKit rasterizes the destination screen before animations start.
    const launchAfterPaint = () => {
      cancelAnimationFrame(frame1);
      cancelAnimationFrame(frame2);
      const backdrop = opening.querySelector<HTMLElement>(":scope > .opening-backdrop");
      if (backdrop !== null) {
        backdrop.style.opacity = "0.999";
      }
      frame1 = requestAnimationFrame(() => {
        frame2 = requestAnimationFrame(() => {
          if (cancelled || "off" in opening.dataset) {
            return;
          }
          if ("holding" in opening.dataset) {
            document.addEventListener("opening-release", proceed, { once: true });
            return;
          }
          launch(opening);
        });
      });
    };

    const proceed = () => {
      if (cancelled || "off" in opening.dataset) {
        return;
      }
      if ("holding" in opening.dataset) {
        document.addEventListener("opening-release", proceed, { once: true });
        return;
      }
      const screen = activeScreen();
      if (screen !== null && screen.hasAttribute("data-loading-screen")) {
        observer?.disconnect();
        observer = new MutationObserver(() => {
          const current = activeScreen();
          if (current === null || !current.hasAttribute("data-loading-screen")) {
            observer?.disconnect();
            if (timer !== undefined) {
              clearTimeout(timer);
              timer = undefined;
            }
            proceed();
          }
        });
        const root = document.querySelector("#root");
        if (root !== null) {
          observer.observe(root, { childList: true, subtree: true });
        }
        timer ??= setTimeout(() => {
          observer?.disconnect();
          timer = undefined;
          if (!cancelled && !("holding" in opening.dataset)) {
            launchAfterPaint();
          }
        }, LOADING_WAIT_MS);
        return;
      }
      launchAfterPaint();
    };

    proceed();
    return cleanup;
  }, [isReady]);
}
