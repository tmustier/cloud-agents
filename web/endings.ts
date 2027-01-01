import { watchLabel } from "../clients/pi-roam/shared/watch-label.ts";
import { useListWrites } from "./list-writes.ts";
import { heldKey, isActiveAction } from "./held-machine.ts";
import { HOLD_MS, useHeld } from "./held.tsx";

/** A press on the same watch or schedule in the chat and on Scheduled is one press, with one Undo. */
export function useEndings(agent: string) {
  const writes = useListWrites();
  const { actions, press } = useHeld();
  const targetOf = (item: string) => ({ kind: "end" as const, agentId: agent, item });
  const end = (item: string, said: string, about: string, work: () => Promise<void>) => {
    const target = targetOf(item);
    press(heldKey(target), {
      target,
      said,
      about,
      ms: HOLD_MS,
      send: work,
    });
  };
  return {
    keeps: (item: string) => {
      const action = actions.get(heldKey(targetOf(item)));
      return action === undefined || !isActiveAction(action);
    },
    endSchedule: (id: string) =>
      end(id, "Deleted", "the schedule", async () => {
        await writes.schedule(agent, "stop", id);
      }),
    endWatch: (url: string) =>
      end(url, "Stopped", `watching ${watchLabel(url)}`, () => writes.unwatch(agent, url)),
  };
}
