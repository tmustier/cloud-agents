import { taskMessageId } from "../src/protocol.ts";
import { api } from "./api.ts";
import { untilVisible } from "./hooks.ts";
import { sendInOrder } from "./sending.ts";
import type { Sending } from "./sending.ts";
import type { beginStart } from "./starting.ts";

type Asked = Parameters<typeof api.start>[0];

/** Whether a request may have arrived all the same, as when a phone puts the page to sleep before the answer. */
const isLost = (error: unknown): boolean =>
  error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError");

/**
 * Starts the agent that the list already shows as `shown`, and takes it off the list if that fails. With `asksAgain`,
 * a request without an answer is made once more when the page is next in sight.
 */
export async function startAgent(
  shown: ReturnType<typeof beginStart>,
  asked: () => Promise<Asked>,
  { asksAgain, brings }: { asksAgain: boolean; brings?: Sending["brings"] },
): Promise<string> {
  try {
    const of = await asked();
    shown.asked(of.requestId);
    const { id } = await api.start(of).catch(async (error: unknown) => {
      if (!asksAgain || !isLost(error)) {
        throw error;
      }
      await untilVisible();
      return api.start(of);
    });
    shown.confirm(id);
    void sendInOrder(id, { key: taskMessageId(id), text: of.task, brings }, () =>
      Promise.resolve(),
    );
    return id;
  } catch (error) {
    const listed = shown.agent();
    if (listed !== undefined) {
      return listed;
    }
    shown.fail();
    throw error;
  }
}
