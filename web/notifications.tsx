import { Button } from "@earendil-works/elanor-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "./api.ts";
import { ownerSignal } from "./owner.ts";
import { AddToHomeScreen, isIPhoneOrIPad, isOnHomeScreen } from "./home-screen.tsx";
import { go, useAction } from "./hooks.ts";
import { BellIcon, CloseIcon } from "./icons.tsx";
import { closeSearch } from "./palette.tsx";
import { Notice } from "./notice.tsx";
import { Group } from "./settings-part.tsx";

/** Whether this device is told, and if it can't be, why. */
type State = "on" | "off" | "blocked" | "install" | "none";

const WORDS: Record<State, string> = {
  on: "This device gets a notification when an agent asks you something, fails or waits for your approval.",
  off: "Get a notification on this device when an agent asks you something, fails or waits for your approval.",
  blocked:
    "Notifications are blocked for this page. Allow them in the browser's or the phone's settings, then come back.",
  install:
    "On an iPhone or iPad, only the app on your home screen can notify you. Press Add to home screen above, then turn notifications on in the app.",
  none: "This browser can't notify for a page.",
};

const isSupported = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

const worker = () => navigator.serviceWorker.register("/notifications.js");

function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const plain = atob(key.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(plain, (letter) => letter.codePointAt(0) ?? 0);
}

/** What the browser says without a wait; undefined where it may notify, as only its subscription tells whether it does. */
function stateAtOnce(): State | undefined {
  if (!isSupported()) {
    return isIPhoneOrIPad ? "install" : "none";
  }
  if (Notification.permission === "granted") {
    return undefined;
  }
  return Notification.permission === "denied" ? "blocked" : "off";
}

async function stateNow(): Promise<State> {
  const known = stateAtOnce();
  if (known !== undefined) {
    return known;
  }
  const registration = await navigator.serviceWorker.getRegistration("/notifications.js");
  const subscription = await registration?.pushManager.getSubscription();
  if (subscription === undefined || subscription === null) {
    return "off";
  }
  return (await api.push(subscription.endpoint)).on ? "on" : "off";
}

/** Subscribes this browser with the Worker's key; one made with an older key is replaced. */
async function subscribed(): Promise<PushSubscription> {
  const registration = await worker();
  const { key } = await api.push();
  const options = { userVisibleOnly: true, applicationServerKey: keyBytes(key) };
  try {
    return await registration.pushManager.subscribe(options);
  } catch (error) {
    const old = await registration.pushManager.getSubscription();
    if (old === null) {
      throw error;
    }
    await old.unsubscribe();
    return registration.pushManager.subscribe(options);
  }
}

async function subscribe(isQuiet: boolean): Promise<void> {
  const subscription = await subscribed();
  const { keys } = subscription.toJSON();
  await api.pushOn({
    endpoint: subscription.endpoint,
    p256dh: keys?.["p256dh"] ?? "",
    auth: keys?.["auth"] ?? "",
    isQuiet,
  });
}

/** Set where its person chose to go without notifications, so that the page doesn't offer them again. */
const DECLINED = "notifications-declined";

let isOffered = false;
const listeners = new Set<() => void>();

function setOffered(now: boolean): void {
  isOffered = now;
  for (const listener of listeners) {
    listener();
  }
}

const listen = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function decline(): void {
  localStorage.setItem(DECLINED, "1");
  setOffered(false);
}

/** An app added to a home screen starts without notifications, also where the one it replaces had them. */
async function lookWhetherToOffer(): Promise<void> {
  setOffered(
    isOnHomeScreen && localStorage.getItem(DECLINED) === null && (await stateNow()) === "off",
  );
}

let needingNow: number | undefined;

function showBadge(): void {
  if (needingNow !== undefined && "setAppBadge" in navigator) {
    // Refused while the app is not installed.
    navigator.setAppBadge(needingNow).catch(() => {});
  }
}

async function turnOn(): Promise<void> {
  // Safari asks only while it still knows that a press led here, so this comes before anything else.
  if ((await Notification.requestPermission()) === "granted") {
    // iOS shows no number that was set before it was allowed to: https://webkit.org/blog/14112/badging-for-home-screen-web-apps/
    showBadge();
    await subscribe(false);
    localStorage.removeItem(DECLINED);
    setOffered(false);
  } else {
    await lookWhetherToOffer();
  }
}

async function turnOff(): Promise<void> {
  decline();
  const registration = await navigator.serviceWorker.getRegistration("/notifications.js");
  const subscription = await registration?.pushManager.getSubscription();
  if (subscription !== undefined && subscription !== null) {
    await api.pushOff(subscription.endpoint);
    await subscription.unsubscribe();
  }
}

/** Takes away the notifications that show: they say what agents said, which a device that is signed out no longer may. */
async function clear(): Promise<void> {
  if (!isSupported()) {
    return;
  }
  const registration = await navigator.serviceWorker.getRegistration("/notifications.js");
  for (const shown of (await registration?.getNotifications()) ?? []) {
    shown.close();
  }
}

const PUSH_RENEWED = "push-renewed";
// agent-default (not a user rule): 2026-12-27 — defer non-critical push registration check after initial paint.
const DEFER_PUSH_MS = 1500;

/** Tells the Worker that a device with notifications is signed in: it says what waits only to those that are. */
async function renew(): Promise<void> {
  if (
    !isSupported() ||
    Notification.permission !== "granted" ||
    sessionStorage.getItem(PUSH_RENEWED) === "1"
  ) {
    return;
  }
  const registration = await navigator.serviceWorker.getRegistration("/notifications.js");
  const subscription = await registration?.pushManager.getSubscription();
  if (subscription !== undefined && subscription !== null) {
    await subscribe(true);
    sessionStorage.setItem(PUSH_RENEWED, "1");
  }
}

/**
 * Keeps what notifications say to the sign-in: those that show go when it has ended, and the Worker hears of each
 * new one, without which it tells this device only that something waits.
 */
export function useNotificationsWhileSignedIn(isSignedOut: boolean, isSignedIn: boolean): void {
  useEffect(() => {
    if (isSignedOut) {
      sessionStorage.removeItem(PUSH_RENEWED);
      clear().catch(() => {});
      return undefined;
    }
    if (!isSignedIn) {
      return undefined;
    }
    const timer = setTimeout(() => {
      renew()
        .then(lookWhetherToOffer)
        .catch(() => {});
    }, DEFER_PUSH_MS);
    return () => clearTimeout(timer);
  }, [isSignedOut, isSignedIn]);
}

/** Keeps on the app's icon how many agents need its person; undefined while that is not known. */
export function useBadge(needing: number | undefined, listVersion?: number): void {
  const dirty = useRef(true);
  useEffect(() => {
    if (needingNow !== needing) {
      needingNow = needing;
      dirty.current = true;
    }
    if (dirty.current && (document.visibilityState === "visible" || ownerSignal.aborted)) {
      showBadge();
      dirty.current = false;
    }
  }, [needing, listVersion]);
  useEffect(() => {
    // A push may change the installed app's badge while away, even if our count is the same on the next read.
    const leaving = () => {
      if (document.visibilityState === "hidden") {
        showBadge();
        dirty.current = true;
      }
    };
    document.addEventListener("visibilitychange", leaving);
    return () => document.removeEventListener("visibilitychange", leaving);
  }, []);
}

/** Opens the agent a pressed notification is about, in the page that already shows. */
export function useNotificationPresses(): void {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) {
      return undefined;
    }
    const heard = ({ data }: MessageEvent<unknown>) => {
      const path =
        typeof data === "object" && data !== null && "open" in data ? data.open : undefined;
      if (typeof path === "string" && /^\/(?:a\/[\w-]+)?$/.test(path)) {
        closeSearch();
        // What is about several agents leads to the list, or here to all that they need.
        const to = path === "/" ? "/focus" : path;
        if (location.pathname !== to) {
          go(to);
        }
      }
    };
    navigator.serviceWorker.addEventListener("message", heard);
    return () => navigator.serviceWorker.removeEventListener("message", heard);
  }, []);
}

/** Offers to turn notifications on, in an app on a home screen that has none. */
export function NotificationsOffer() {
  const isShown = useSyncExternalStore(listen, () => isOffered);
  const { pending, problem, run } = useAction();
  if (!isShown) {
    return null;
  }
  return (
    <section className="notifications-offer" aria-label="Notifications">
      <div>
        <BellIcon />
        <p>Notifications are off</p>
        <Button disabled={pending} onClick={() => void run(turnOn)}>
          Turn on
        </Button>
        <button type="button" className="icon" aria-label="Not now" onClick={decline}>
          <CloseIcon />
        </button>
      </div>
      <Notice problem={problem} />
    </section>
  );
}

/** Whether this device is notified, what of, and the way to change that. */
export function Notifications() {
  const [state, setState] = useState(stateAtOnce);
  const shown = state ?? (localStorage.getItem(DECLINED) === null ? "on" : "off");
  const { pending, problem, run } = useAction();
  const look = useCallback(
    () =>
      // Turning it on says what is wrong.
      stateNow().then(setState, () => setState("off")),
    [],
  );
  useEffect(() => {
    void look();
  }, [look]);
  const change = (work: () => Promise<void>) =>
    void run(async () => {
      try {
        await work();
      } finally {
        await look();
      }
    });
  return (
    <Group label="Notifications" note={WORDS[shown]}>
      <div className="item">
        <AddToHomeScreen />
      </div>
      <div className="item-head">
        <span className="what">This device</span>
        {shown === "on" || shown === "off" ? (
          <Button
            disabled={pending || state === undefined}
            hierarchy={shown === "on" ? "secondary" : "primary"}
            onClick={() => change(shown === "on" ? turnOff : turnOn)}
          >
            {shown === "on" ? "Turn off" : "Turn on"}
          </Button>
        ) : (
          <span className="value quiet">Off</span>
        )}
      </div>
      <Notice problem={problem} />
    </Group>
  );
}
