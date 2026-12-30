import { useState, useSyncExternalStore } from "react";
import { ChevronIcon, ShareIcon } from "./icons.tsx";

/** What Chromium browsers hand a page that can be installed; TypeScript's DOM types lack it. */
type Offer = Event & { prompt: () => Promise<{ outcome: "accepted" | "dismissed" }> };

const isOffer = (event: Event): event is Offer =>
  "prompt" in event && typeof event.prompt === "function";

let offer: Offer | undefined;
const listeners = new Set<() => void>();

function setOffer(now: Offer | undefined): void {
  offer = now;
  for (const listener of listeners) {
    listener();
  }
}

// Browsers may send it once, before anything is drawn.
window.addEventListener("beforeinstallprompt", (event) => {
  if (isOffer(event)) {
    setOffer(event);
  }
});
window.addEventListener("appinstalled", () => setOffer(undefined));

const listen = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** An offer can be taken once; the browser sends another if its person turns it down. */
function takeOffer(taken: Offer): void {
  setOffer(undefined);
  // A press the browser doesn't take for a person's own leaves the offer unused.
  taken.prompt().catch(() => setOffer(taken));
}

/** Whether the page runs as an app of its own, as from a phone's home screen. */
export const isOnHomeScreen = window.matchMedia("(display-mode: standalone)").matches;

// An iPad's Safari says it is a Mac, but no Mac has a touch screen.
export const isIPhoneOrIPad =
  /iPhone|iPad/.test(navigator.userAgent) ||
  (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
const isAndroid = navigator.userAgent.includes("Android");

/**
 * Whether a sign-in at another site can end back on the page. An iPhone's home screen opens it over the page, in a
 * browser that may not be signed in to it. Android's shares its sign-ins with the browser, and is whole again once the
 * address is ours.
 */
export const canComeBack = !isOnHomeScreen || isAndroid;

/** Safari's own scheme, which opens it from another app's browser too. */
const inSafari = () => `x-safari-${location.origin}/`;

function Steps() {
  if (!isIPhoneOrIPad) {
    return <p>Open the browser’s menu, then press Add to Home screen or Install.</p>;
  }
  return (
    <>
      <p>
        Press Share <ShareIcon /> by the address or in the browser’s menu. Scroll down and press Add
        to Home Screen.
      </p>
      <p>
        Chrome, Safari and most other browsers have it. The one inside another app may not:{" "}
        <a href={inSafari()}>open in Safari</a>.
      </p>
    </>
  );
}

/**
 * Puts the page on the home screen, or among a computer's apps: with one press where the browser lets a page ask for
 * it, else by saying how. Shows nothing where it is there already or can't be done.
 */
export function AddToHomeScreen({ isInMenu = false }: { isInMenu?: boolean }) {
  const offered = useSyncExternalStore(listen, () => offer);
  const [isOpen, setOpen] = useState(false);
  const isPhone = isIPhoneOrIPad || isAndroid;
  if (isOnHomeScreen || (offered === undefined && !isPhone)) {
    return null;
  }
  const label = isPhone ? "Add to home screen" : "Install as an app";
  const inside = isInMenu ? (
    <>
      <ShareIcon />
      {label}
    </>
  ) : (
    <span className="what">{label}</span>
  );
  const look = isInMenu ? "place-link" : "item-head";
  if (offered !== undefined) {
    return (
      <button type="button" className={`${look} install`} onClick={() => takeOffer(offered)}>
        {inside}
      </button>
    );
  }
  return (
    <>
      <button
        type="button"
        className={look}
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
      >
        {inside}
        {!isInMenu && <ChevronIcon />}
      </button>
      {isOpen && (
        <div className={isInMenu ? "add-steps" : "item-body add-steps"}>
          <Steps />
        </div>
      )}
    </>
  );
}
