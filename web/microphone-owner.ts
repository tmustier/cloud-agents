import { useCallback, useLayoutEffect } from "react";
import type { RefObject } from "react";
import { ownerSignal } from "./owner.ts";
import { readDuringCall } from "./reading.ts";

type Place = RefObject<HTMLElement | null>;
type When = "call" | "recording" | "handoff";

export type MicLeaseOwner<T = Place> = {
  readonly place: T;
  readonly stop: () => void;
};

export type MicLeaseState<T = Place> =
  | { readonly phase: "idle" }
  | { readonly phase: "owned"; readonly token: number; readonly owner: MicLeaseOwner<T> };

/** Generation-tagged microphone lease that handles re-entrant acquisition without leaking observers. */
export class MicLease<T = Place> {
  #state: MicLeaseState<T> = { phase: "idle" };
  #nextToken = 0;

  get state(): MicLeaseState<T> {
    return this.#state;
  }

  acquire(
    place: T,
    canAcquire: () => boolean,
    onLost: () => void,
    attach: (stop: () => void) => () => void,
  ): (() => void) | undefined {
    if (!canAcquire()) {
      return undefined;
    }
    const token = ++this.#nextToken;
    if (this.#state.phase === "owned") {
      this.#state.owner.stop();
    }
    if (this.#nextToken !== token || this.#state.phase !== "idle" || !canAcquire()) {
      return undefined;
    }
    let active = true;
    let detach: (() => void) | undefined;
    const release = () => {
      if (!active) {
        return;
      }
      active = false;
      detach?.();
      detach = undefined;
      if (this.#state.phase === "owned" && this.#state.token === token) {
        this.#state = { phase: "idle" };
      }
    };
    const stop = () => {
      if (!active) {
        return;
      }
      release();
      onLost();
    };
    const owner: MicLeaseOwner<T> = { place, stop };
    this.#state = { phase: "owned", token, owner };
    try {
      detach = attach(stop);
    } catch (error) {
      release();
      throw error;
    }
    return release;
  }

  stopIfPlace(place: T): void {
    if (this.#state.phase === "owned" && this.#state.owner.place === place) {
      this.#state.owner.stop();
    }
  }

  stopCurrent(): void {
    if (this.#state.phase === "owned") {
      this.#state.owner.stop();
    }
  }
}

const lease = new MicLease<Place>();
ownerSignal.addEventListener("abort", () => lease.stopCurrent());

/** Owns capture while `place` shows its controls. Calls can also continue in another tab. */
export function useMicrophoneOwner(place: Place) {
  useLayoutEffect(() => () => lease.stopIfPlace(place), [place]);
  return useCallback((when: When, lost: () => void) => own(place, when, lost), [place]);
}

const shown = (at: HTMLElement | null) =>
  at !== null &&
  at.isConnected &&
  at.closest('[inert], [data-base-ui-inert], [aria-hidden="true"], [data-menu]') === null &&
  document.querySelector("dialog:modal") === null &&
  at.checkVisibility({ visibilityProperty: true });

function own(place: Place, kind: When, onLost: () => void) {
  const canAcquire = () =>
    !ownerSignal.aborted && (kind === "handoff" || !document.hidden) && shown(place.current);
  return lease.acquire(place, canAcquire, onLost, (stop) => {
    const watching = new AbortController();
    const { signal } = watching;
    const check = () => {
      if ((kind === "recording" && document.hidden) || !shown(place.current)) {
        stop();
      }
    };
    const observer = new MutationObserver((changes) => {
      if (
        changes.some(({ target }) => target.nodeName === "DIALOG" || target.contains(place.current))
      ) {
        check();
      }
    });
    if (kind !== "recording") {
      readDuringCall(signal);
    }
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
    window.addEventListener("pagehide", stop, { signal });
    window.addEventListener("resize", check, { signal });
    document.addEventListener("visibilitychange", check, { signal });
    return () => {
      watching.abort();
      observer.disconnect();
    };
  });
}
