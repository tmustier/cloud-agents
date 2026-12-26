import { Button, Popover } from "@earendil-works/elanor-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "./api.ts";
import { go, useAction } from "./hooks.ts";
import { BellIcon } from "./icons.tsx";
import { Notice } from "./notice.tsx";

/** Whether this device is told, and if it can't be, why. */
type State = "on" | "off" | "blocked" | "install" | "none";

const WORDS: Record<State, string> = {
  on: "This device gets a notification when an agent asks you something, fails or waits for your approval.",
  off: "Get a notification on this device when an agent asks you something, fails or waits for your approval.",
  blocked:
    "Notifications are blocked for this page. Allow them in the browser's or the phone's settings, then come back.",
  install:
    "On an iPhone or iPad, add this page to the Home Screen first (Share, then Add to Home Screen) and turn notifications on from there.",
  none: "This browser can't notify for a page.",
};

const isSupported = () =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

const worker = () => navigator.serviceWorker.register("/notifications.js");

function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const plain = atob(key.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(plain, (letter) => letter.codePointAt(0) ?? 0);
}

async function stateNow(): Promise<State> {
  if (!isSupported()) {
    return /iPhone|iPad/.test(navigator.userAgent) ? "install" : "none";
  }
  if (Notification.permission === "denied") {
    return "blocked";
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

async function turnOn(): Promise<void> {
  // Safari asks only while it still knows that a press led here, so this comes before anything else.
  if ((await Notification.requestPermission()) !== "granted") {
    return;
  }
  const subscription = await subscribed();
  const { keys } = subscription.toJSON();
  await api.pushOn({
    endpoint: subscription.endpoint,
    p256dh: keys?.["p256dh"] ?? "",
    auth: keys?.["auth"] ?? "",
  });
}

async function turnOff(): Promise<void> {
  const registration = await navigator.serviceWorker.getRegistration("/notifications.js");
  const subscription = await registration?.pushManager.getSubscription();
  if (subscription !== undefined && subscription !== null) {
    await api.pushOff(subscription.endpoint);
    await subscription.unsubscribe();
  }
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
        go(path);
      }
    };
    navigator.serviceWorker.addEventListener("message", heard);
    return () => navigator.serviceWorker.removeEventListener("message", heard);
  }, []);
}

/** The bell in the list's bar: whether this device is notified, and the way to change that. */
export function Notifications() {
  const [state, setState] = useState<State>();
  const { pending, problem, run } = useAction();
  const look = useCallback(async () => {
    try {
      setState(await stateNow());
    } catch {
      // Turning it on says what is wrong.
      setState("off");
    }
  }, []);
  useEffect(() => {
    const first = setTimeout(() => void look());
    return () => clearTimeout(first);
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
    <Popover.Root onOpenChange={(isOpen) => isOpen && void look()}>
      <Popover.Trigger
        className="icon"
        aria-label={state === "on" ? "Notifications, on" : "Notifications, off"}
        data-on={state === "on" ? "" : undefined}
      >
        <BellIcon />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="end" sideOffset={4}>
          <Popover.Popup>
            <div className="notify">
              <Popover.Title>Notifications</Popover.Title>
              <p>{WORDS[state ?? "off"]}</p>
              <Notice problem={problem} />
              {(state === "on" || state === "off" || state === undefined) && (
                <Button
                  disabled={pending || state === undefined}
                  hierarchy={state === "on" ? "secondary" : "primary"}
                  onClick={() => change(state === "on" ? turnOff : turnOn)}
                >
                  {state === "on" ? "Turn off for this device" : "Turn on"}
                </Button>
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
