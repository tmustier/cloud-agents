import { SCREENS } from "./screens.ts";
import type { Screen } from "./screens.ts";

export type Opening = Screen & { wide?: boolean; compose?: boolean };

export const OPENINGS: ReadonlyArray<Opening> = [
  ...SCREENS.map((screen) => ({
    ...screen,
    wide: screen.open !== undefined,
    ...(screen.path === "/a/secret" && { shows: ".questions input[type=password]" }),
    ...(screen.path === "/a/asks" && { shows: ".questions .skip" }),
    ...(screen.path === "/a/approval" && { shows: ".approval button" }),
    ...(screen.path === "/focus" && { shows: ".focus .questions, .focus .approval" }),
  })),
  { name: "Threads (wide)", path: "/", wide: true },
  { name: "Thread menu", path: "/a/merged", wide: true },
  { name: "Running menu", path: "/a/works", wide: true },
  { name: "Archived chat", path: "/a/gone" },
  { name: "Chat with a failed turn", path: "/a/failed" },
  { name: "Chat with a sign-in", path: "/a/connect" },
  { name: "Chat with fields", path: "/a/fill", shows: ".questions form input[type=password]" },
  { name: "Chat with schedules", path: "/a/daily" },
  { name: "Chat with a portal", path: "/a/pull" },
  { name: "Portal", path: "/a/pull/portal/5173", shows: ".portal iframe" },
  { name: "Send message", path: "/a/merged", compose: true },
  { name: "Send to a running agent", path: "/a/works", compose: true },
  { name: "Start agent", path: "/new", compose: true },
];

export type Mode = "refused" | "offline" | "timeout" | "left" | "saved";
export type Control = { key: string; label: string; saved?: boolean };
export type Observation = {
  controls: Array<Control>;
  requests: Array<string>;
  unknown: Array<string>;
  broken: Array<string>;
};
