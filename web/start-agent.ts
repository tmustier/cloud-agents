import { taskMessageId } from "../src/protocol.ts";
import { api } from "./api.ts";
import { hold, letGo, sendHeld, setAside } from "./outbox.ts";
import type { Posted } from "./outbox.ts";
import { ownerSignal } from "./owner.ts";
import { sendInOrder } from "./sending.ts";
import type { Sending } from "./sending.ts";
import type { beginStart } from "./starting.ts";

type Asked = Parameters<typeof api.start>[0];
type Started = Extract<Posted, { kind: "start" }>;

/**
 * Starts the agent that the list already shows as `shown`, and takes it off the list if that fails. What is `held` waits
 * for a connection, also after the app was closed, and stays in the list when it is refused. Undefined then, and when
 * another tab started or took back what was held.
 */
export async function startAgent(
  shown: ReturnType<typeof beginStart>,
  asked: () => Promise<Asked>,
  {
    held,
    brings,
    waited,
  }: {
    held?: { key: string; now: () => Pick<Started, "row" | "written"> };
    brings?: Sending["brings"];
    /** Hears that it is not on its way yet. */
    waited?: () => void;
  },
): Promise<string | undefined> {
  try {
    const body = await asked();
    shown.asked(body.requestId);
    const ask = (signal?: AbortSignal) => api.start(body, signal);
    const send = ({ key, now }: NonNullable<typeof held>) => {
      hold({ kind: "start", key, ...now(), body });
      return sendHeld(key, ask, (why) => {
        shown.waits(why, key);
        waited?.();
      });
    };
    const started = await (held === undefined ? ask() : send(held));
    if (started === undefined) {
      shown.fail();
      return undefined;
    }
    const { id } = started;
    shown.confirm(id);
    void sendInOrder(id, { key: taskMessageId(id), text: body.task, brings }, () =>
      Promise.resolve(),
    ).catch((error: unknown) => {
      if (!ownerSignal.aborted) {
        reportError(error);
      }
    });
    return id;
  } catch (error) {
    const listed = shown.agent();
    if (listed === undefined && held !== undefined && setAside(held.key, error, shown)) {
      return undefined;
    }
    if (held !== undefined) {
      letGo(held.key, error);
    }
    if (listed !== undefined) {
      return listed;
    }
    shown.fail();
    throw error;
  }
}
