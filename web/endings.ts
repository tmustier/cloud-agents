import { watchLabel } from "../clients/pi-roam/watch-label.ts";
import { api } from "./api.ts";
import { END, useHeld } from "./held.tsx";

// agent-default (not a user rule): 2026-12-27 — how long ending a schedule or watch can be taken back.
const HOLD_MS = 5000;

/** A press on the same watch or schedule in the chat and on Scheduled is one press, with one Undo. */
export function useEndings(agent: string, refresh: () => Promise<void>) {
  const { press, presses, sent } = useHeld();
  const key = (item: string) => `${END}${agent} ${item}`;
  const end = (item: string, said: string, about: string, work: () => Promise<void>) =>
    press(key(item), {
      said,
      about,
      ms: HOLD_MS,
      send: async () => {
        await work();
        await refresh();
      },
    });
  return {
    keeps: (item: string) => !presses.has(key(item)) && !sent.has(key(item)),
    endSchedule: (id: string) =>
      end(id, "Ended", "the schedule", () => api.schedule(agent, "stop", id)),
    endWatch: (url: string) =>
      end(url, "Stopped", `watching ${watchLabel(url)}`, () => api.unwatch(agent, url)),
  };
}
