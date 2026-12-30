/*
 * Adapted from badlogic/pi-roam-computer-use (MIT License).
 */

import { apart, type Point, type TwoAct, TwoFingers } from "./desktop-two-fingers.ts";

/** Browser PointerEvent button values: 0 left, 2 right, 1 middle. */
export type MouseButton = 0 | 1 | 2;

export type PadAct =
	| { readonly do: "by"; readonly dx: number; readonly dy: number }
	| { readonly do: "click"; readonly button: MouseButton; readonly clicks: number }
	| { readonly do: "hold" | "release" }
	| TwoAct
	| { readonly do: "leave" };

const SLOP = 8;
const TAP_MS = 300;
export const HOLD_MS = 350;
const STILL_MS = 150;
const STILL = 4;
const TREMBLES = 16;
const AGAIN_MS = 300;
const FASTER = 0.9;
const FASTEST = 3;

/** 1 finger = left (0), 2 fingers = right (2), 3 fingers = middle (1). */
const TAPS: readonly MouseButton[] = [0, 2, 1];

type State =
	| { readonly kind: "none" }
	| { readonly kind: "resting"; readonly since: number; readonly most: number; readonly again: boolean }
	| { readonly kind: "moving" }
	| { readonly kind: "dragging"; readonly by: number }
	| { readonly kind: "two"; readonly fingers: TwoFingers }
	| { readonly kind: "panning"; readonly start: Point; readonly begins: boolean }
	| { readonly kind: "left" }
	| { readonly kind: "done" };

type Finger = {
	readonly from: Point;
	readonly at: Point;
	readonly time: number;
	readonly still: Point;
	readonly since: number;
};

/** Phone trackpad state machine: relative pointer with acceleration, multi-finger taps, hold-to-drag, 2-finger scroll/zoom. */
export class Trackpad {
	readonly #act: (act: PadAct) => void;
	readonly #fingers = new Map<number, Finger>();
	#state: State = { kind: "none" };
	#lastTap: { readonly time: number; readonly clicks: number } | undefined;

	constructor(act: (act: PadAct) => void) {
		this.#act = act;
	}

	down(id: number, at: Point, time: number): void {
		this.#fingers.set(id, { from: at, at, time, still: at, since: time });
		const count = this.#fingers.size;
		const state = this.#state;
		if (state.kind === "none") {
			const again = this.#lastTap !== undefined && time - this.#lastTap.time < AGAIN_MS;
			this.#state = { kind: "resting", since: time, most: 1, again };
		} else if (state.kind === "resting") {
			this.#state = count > TAPS.length ? { kind: "done" } : { ...state, most: Math.max(state.most, count) };
		} else if ((state.kind === "moving" || state.kind === "left") && count === 2) {
			this.#two("at");
		} else if (state.kind === "panning" && count === 2) {
			this.#two("at", true);
		} else if (state.kind !== "dragging") {
			this.#leave();
			this.#state = { kind: "done" };
		}
	}

	rested(time: number): boolean {
		const state = this.#state;
		const isOne = (state.kind === "resting" && state.most === 1) || state.kind === "moving";
		const [finger, second] = [...this.#fingers.values()];
		if (!isOne || finger === undefined || second !== undefined || apart(finger.from, finger.at) > TREMBLES) {
			return false;
		}
		if (time - finger.since < STILL_MS) return true;
		this.#hold();
		return false;
	}

	move(id: number, at: Point, time: number): void {
		const finger = this.#fingers.get(id);
		if (finger === undefined) return;
		const isStill = apart(finger.still, at) < STILL;
		this.#fingers.set(id, { ...finger, at, time, ...(isStill ? {} : { still: at, since: time }) });
		const state = this.#state;
		switch (state.kind) {
			case "resting":
				if (apart(finger.from, at) >= SLOP) this.#begin(state);
				return;
			case "moving":
				this.#by(finger, at, time);
				return;
			case "panning":
				this.#act({ do: "zoom", begins: state.begins, from: state.start, to: at, scale: 1 });
				this.#state = { ...state, begins: false };
				return;
			case "dragging":
				if (id === state.by) this.#by(finger, at, time);
				return;
		}
	}

	frame(): void {
		if (this.#state.kind !== "two" || this.#fingers.size !== 2) return;
		const places = this.#places("at");
		if (places === undefined) return;
		const act = this.#state.fingers.at(places);
		if (act !== undefined) this.#act(act);
	}

	up(id: number, time: number): void {
		if (!this.#fingers.has(id)) return;
		this.frame();
		this.#fingers.delete(id);
		const state = this.#state;
		const isLast = this.#fingers.size === 0;
		if (state.kind === "dragging") {
			if (id !== state.by) return;
			this.#act({ do: "release" });
		} else if (state.kind === "resting") {
			if (!isLast) return;
			this.#tap(state, time);
		}
		if (state.kind !== "resting") this.#lastTap = undefined;
		const goesOn = this.#fingers.size === 1 && this.#hasPicture();
		if (!goesOn) this.#leave();
		const remaining = [...this.#fingers.values()][0];
		if (isLast) this.#state = { kind: "none" };
		else if (goesOn && remaining !== undefined) {
			this.#state = { kind: "panning", start: remaining.at, begins: true };
		} else if (this.#fingers.size === 1 && (state.kind === "two" || state.kind === "left")) {
			this.#state = { kind: "left" };
		} else this.#state = { kind: "done" };
	}

	cancel(): void {
		if (this.#state.kind === "dragging") this.#act({ do: "release" });
		this.#leave();
		this.#fingers.clear();
		this.#state = { kind: "none" };
		this.#lastTap = undefined;
	}

	#tap({ since, most, again }: Extract<State, { kind: "resting" }>, time: number): void {
		const clicks = again && most === 1 && this.#lastTap !== undefined ? Math.min(this.#lastTap.clicks + 1, 3) : 1;
		this.#lastTap = undefined;
		if (time - since > Math.max(TAP_MS, most === 1 ? HOLD_MS : 0)) return;
		const button = TAPS[most - 1];
		if (button === undefined) return;
		this.#act({ do: "click", button, clicks });
		if (most === 1) this.#lastTap = { time, clicks };
	}

	#begin({ again, most }: Extract<State, { kind: "resting" }>): void {
		if (this.#fingers.size < most) this.#state = { kind: "done" };
		else if (this.#fingers.size === 2) this.#two("from");
		else if (this.#fingers.size > 2) this.#state = { kind: "done" };
		else if (again) this.#hold();
		else this.#state = { kind: "moving" };
	}

	#hold(): void {
		const firstId = [...this.#fingers.keys()][0];
		if (firstId === undefined) return;
		this.#act({ do: "hold" });
		this.#state = { kind: "dragging", by: firstId };
	}

	#by(before: Finger, at: Point, time: number): void {
		const speed = apart(before.at, at) / Math.max(1, time - before.time);
		const farther = Math.min(1 + speed * FASTER, FASTEST);
		this.#act({ do: "by", dx: (at.x - before.at.x) * farther, dy: (at.y - before.at.y) * farther });
	}

	#two(which: "at" | "from", freely = false): void {
		const places = this.#places(which);
		if (places === undefined) return;
		this.#state = { kind: "two", fingers: new TwoFingers(places, freely) };
	}

	#hasPicture(): boolean {
		const state = this.#state;
		return state.kind === "panning" || (state.kind === "two" && state.fingers.zooms);
	}

	#leave(): void {
		if (this.#hasPicture()) this.#act({ do: "leave" });
	}

	#places(which: "at" | "from"): readonly [Point, Point] | undefined {
		const [a, b] = [...this.#fingers.values()];
		if (a === undefined || b === undefined) return undefined;
		return [a[which], b[which]];
	}
}
