const places = ["focus", "threads", "scheduled", "archive"] as const;
export type Place = (typeof places)[number];

export const PLACE_PATHS: Readonly<Record<Place, string>> = {
  focus: "/focus",
  threads: "/",
  scheduled: "/scheduled",
  archive: "/archive",
};

const at = new Map<string, Place>(places.map((place) => [PLACE_PATHS[place], place]));
at.set("/standing", "scheduled");

export const placeAt = (path: string): Place | undefined => at.get(path);

export const MODELS_PATH = "/settings/models";

export type Page = {
  screen: Place | "chat" | "new" | "settings" | "models" | "cost";
  place?: Place;
  id?: string;
  view?: string;
  portal?: number;
  file?: string;
  settingsPart?: string;
};

export function pageAt(path: string): Page | undefined {
  const place = placeAt(path);
  if (place !== undefined) {
    return { screen: place, place };
  }
  if (path === "/new") {
    return { screen: "new" };
  }
  if (path === "/cost" || path === "/usage") {
    return { screen: "cost" };
  }
  const settings = /^\/settings(?:\/([a-z]+))?$/.exec(path);
  if (settings !== null) {
    return { screen: path === MODELS_PATH ? "models" : "settings", settingsPart: settings[1] };
  }
  const [, id, view, port, file] =
    /^\/a\/([\w-]{1,100})(?:\/(?:(changes|desktop|terminal|agents)|portal\/(\d{1,5})|file\/([\w-]{1,100})))?$/.exec(
      path,
    ) ?? [];
  if (id === undefined) {
    return undefined;
  }
  return { screen: "chat", id, view, portal: port === undefined ? undefined : Number(port), file };
}
