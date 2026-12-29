/** What the menu leads to. Each fills the screen of a phone, and chats, Settings and the like open over it. */
export type Place = "focus" | "threads" | "scheduled" | "archive";

export const PLACE_PATHS: Readonly<Record<Place, string>> = {
  focus: "/focus",
  threads: "/",
  scheduled: "/scheduled",
  archive: "/archive",
};

const PLACES: ReadonlyMap<string, Place> = new Map([
  ["/", "threads"],
  ["/focus", "focus"],
  ["/scheduled", "scheduled"],
  // The page was called Standing until 28 December 2026.
  ["/standing", "scheduled"],
  ["/archive", "archive"],
]);

export const placeAt = (path: string): Place | undefined => PLACES.get(path);

let last: Place = "threads";

/** Notes the place at `path`, if it is one, as the one that what opens next lies over. */
export function arriveAt(path: string): void {
  last = placeAt(path) ?? last;
}

export const lastPlace = (): Place => last;
export const placePath = (): string => PLACE_PATHS[last];
