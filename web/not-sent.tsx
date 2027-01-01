import { Button } from "@earendil-works/elanor-react";
import { HOLD_MS, useHeld } from "./held.tsx";
import { heldKey } from "./held-machine.ts";
import { ticks } from "./haptics.ts";
import { go, newIn } from "./hooks.ts";
import { dropRefused, placeOfRefused, sendRefused, takeBack } from "./outbox.ts";
import { useStartWaits } from "./starting.ts";

/** Why the new agent in the row `id` wasn’t sent, with what its owner can do about it. */
export function NotSent({ id, task, leaves }: { id: string; task: string; leaves?: () => void }) {
  const waits = useStartWaits(id);
  const { press } = useHeld();
  if (waits?.isRefused !== true) {
    return null;
  }
  const { key, why } = waits;
  const remove = () => {
    const target = { kind: "archive" as const, ids: [id] };
    press(heldKey(target), {
      said: "Deleted",
      about: task,
      ms: HOLD_MS,
      target,
      send: async () => void (await dropRefused(key)),
    });
    leaves?.();
  };
  return (
    <>
      <h2>Not sent</h2>
      <p>{why}</p>
      <div className="buttons">
        <Button ref={ticks} onClick={() => void sendRefused(key)}>
          Try again
        </Button>
        <Button
          hierarchy="secondary"
          onClick={() => {
            const place = placeOfRefused(key);
            takeBack(key);
            go(
              place === undefined ? "/new" : newIn(place === "none" ? undefined : place),
              leaves !== undefined,
            );
          }}
        >
          Edit
        </Button>
        <Button hierarchy="secondary" onClick={remove}>
          Delete
        </Button>
      </div>
    </>
  );
}
