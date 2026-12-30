import { PLACE_PATHS, placeAt } from "../src/page-route.ts";
import type { Place } from "../src/page-route.ts";
export { PLACE_PATHS, placeAt };
export type { Place };

let last: Place = "threads";

/** Notes the place at `path`, if it is one, as the one that what opens next lies over. */
export function arriveAt(path: string): void {
  last = placeAt(path) ?? last;
}

export const lastPlace = (): Place => last;
export const placePath = (): string => PLACE_PATHS[last];
