import { taskMessageId } from "../src/protocol.ts";
import { api } from "./api.ts";
import { hold, letGo, sendHeld } from "./outbox.ts";
import type { Posted } from "./outbox.ts";
import { ownerSignal } from "./owner.ts";
import { sendInOrder } from "./sending.ts";
import type { Sending } from "./sending.ts";
import type { beginStart } from "./starting.ts";

type Asked = Parameters<typeof api.start>[0];
type Started = Extract<Posted, { kind: "start" }>;

/**
 * Starts the agent that the list already shows as `shown`, and takes it off the list if that fails. What is `held` waits
 * for a connection, also after the app was closed.
 */
export async function startAgent(
  shown: ReturnType<typeof beginStart>,
  asked: () => Promise<Asked>,
  {
    held,
    brings,
  }: {
    held?: { key: string; now: () => Pick<Started, "row" | "written"> };
    brings?: Sending["brings"];
  },
): Promise<string> {
  try {
    const body = await asked();
    shown.asked(body.requestId);
    const ask = (signal?: AbortSignal) => api.start(body, signal);
    const send = ({ key, now }: NonNullable<typeof held>) => {
      hold({ kind: "start", key, ...now(), body });
      return sendHeld(key, ask, (why) => shown.waits(why, key));
    };
    const started = await (held === undefined ? ask() : send(held));
    if (started === undefined) {
      throw new Error("Another tab sent it.");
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
    if (held !== undefined) {
      letGo(held.key, error);
    }
    const listed = shown.agent();
    if (listed !== undefined) {
      return listed;
    }
    shown.fail();
    throw error;
  }
}
