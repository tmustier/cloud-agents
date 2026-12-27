import { useEffect, useState } from "react";
import { scriptIn } from "./page-script.ts";

// agent-default (not a user rule): 2026-12-27 — how often a page in view asks whether it is still the newest.
const ASK_MS = 5 * 60_000;

/** Offers to load the page again once the Worker has a newer one. What is written in the message box is kept. */
export function Newer() {
  const [isOut, setOut] = useState(false);
  useEffect(() => {
    const mine = scriptIn(document.documentElement.outerHTML);
    let lastAsked = Date.now();
    const ask = async () => {
      if (mine === undefined || document.visibilityState !== "visible") {
        return;
      }
      if (Date.now() - lastAsked < ASK_MS) {
        return;
      }
      lastAsked = Date.now();
      try {
        const answer = await fetch("/", { redirect: "manual", cache: "no-store" });
        const newest = answer.ok ? scriptIn(await answer.text()) : undefined;
        setOut(newest !== undefined && newest !== mine);
      } catch {
        // Offline: the next time will do.
      }
    };
    const again = () => void ask();
    const timer = setInterval(again, ASK_MS);
    document.addEventListener("visibilitychange", again);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", again);
    };
  }, []);
  return !isOut ? null : (
    <button type="button" className="newer" onClick={() => location.reload()}>
      A newer version is out <b>Reload</b>
    </button>
  );
}
