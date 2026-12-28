/*
 * Adapted from badlogic/pi-roam-computer-use (MIT License).
 */

export type Point = { readonly x: number; readonly y: number };

export type TwoAct =
	| { readonly do: "scroll"; readonly at: Point; readonly dx: number; readonly dy: number }
	| {
			readonly do: "zoom";
			readonly begins: boolean;
			readonly from: Point;
			readonly to: Point;
			readonly scale: number;
	  };

type Pair = { readonly middle: Point; readonly distance: number };

const DECIDED = 16;
const EARLY = 90;
const CLEARLY = 24;

export function apart(a: Point, b: Point): number {
	return Math.hypot(a.x - b.x, a.y - b.y);
}

function pair([a, b]: readonly [Point, Point]): Pair {
	return { middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distance: Math.max(24, apart(a, b)) };
}

/** Disambiguates two-finger scroll vs pinch-zoom from initial finger motion. */
export class TwoFingers {
	readonly #freely: boolean;
	readonly #start: Pair;
	#from: Pair;
	#last: Pair;
	#mode: "scroll" | "zoom" | undefined;

	constructor(fingers: readonly [Point, Point], freely: boolean) {
		this.#start = pair(fingers);
		this.#from = this.#start;
		this.#last = this.#start;
		this.#freely = freely;
	}

	get zooms(): boolean {
		return this.#mode === "zoom";
	}

	at(fingers: readonly [Point, Point]): TwoAct | undefined {
		const now = pair(fingers);
		const { middle: last, distance } = this.#last;
		if (last.x === now.middle.x && last.y === now.middle.y && distance === now.distance) return undefined;
		this.#last = now;
		const before = this.#mode;
		this.#mode = this.#modeAt(now);
		if (this.#mode === undefined) return undefined;
		if (this.#mode === "scroll") {
			const { middle } = this.#from;
			this.#from = now;
			return { do: "scroll", at: now.middle, dx: middle.x - now.middle.x, dy: middle.y - now.middle.y };
		}
		const begins = before !== "zoom";
		if (begins && !this.#freely) this.#from = now;
		return {
			do: "zoom",
			begins,
			from: this.#from.middle,
			to: now.middle,
			scale: now.distance / this.#from.distance,
		};
	}

	#modeAt({ middle, distance }: Pair): "scroll" | "zoom" | undefined {
		if (this.#freely || this.#mode === "zoom") return "zoom";
		const moved = apart(middle, this.#start.middle);
		const spread = Math.abs(distance - this.#start.distance);
		if (this.#mode === undefined && moved + spread < DECIDED) return undefined;
		if (this.#mode === undefined) return spread > moved ? "zoom" : "scroll";
		return moved + spread < EARLY && spread > CLEARLY && spread > moved ? "zoom" : "scroll";
	}
}
