import { useState, useSyncExternalStore } from "react";
import { ChevronIcon, ShareIcon } from "./icons.tsx";

// Chromium's `beforeinstallprompt` event, which TypeScript's DOM types lack.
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

// Browsers may fire it once, before anything is drawn.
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

// Each event's `prompt()` works once; the browser fires another event if the person dismisses it.
function takeOffer(taken: Offer): void {
  setOffer(undefined);
  // `prompt()` rejects without user activation, which leaves the offer unused.
  taken.prompt().catch(() => setOffer(taken));
}

export const isOnHomeScreen = window.matchMedia("(display-mode: standalone)").matches;

// An iPad's Safari reports itself as a Mac, but no Mac has a touch screen.
export const isIPhoneOrIPad =
  /iPhone|iPad/.test(navigator.userAgent) ||
  (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
const isAndroid = navigator.userAgent.includes("Android");

// An app from an iPhone's Home Screen opens another site's sign-in in a separate browser that may not be signed in to
// the page. On Android it shares its sign-ins with the browser and returns to the app once the address is ours again.
export const canComeBack = !isOnHomeScreen || isAndroid;

// Safari's URL scheme, which also opens the page from another app's browser.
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
        Not there? You may be in another app’s browser: <a href={inSafari()}>open in Safari</a>.
      </p>
    </>
  );
}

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
