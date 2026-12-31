import type { AgentAsk } from "../clients/pi-roam/shared/agent-row.ts";
import { QUESTION_CLOSED } from "../src/asks.ts";
import { api } from "./api.ts";
import { forgetReplies, repliesTo } from "./replies-kept.ts";

/**
 * Sends the answers settled so far to those of `asks` that are open, before words that would close them unanswered:
 * an option that was pressed, and whatever was given to a question that its owner has gone on from. One that was closed
 * meanwhile holds nothing up.
 */
export async function sendPicked(agent: string, asks: ReadonlyArray<AgentAsk>): Promise<void> {
  const { picked, at } = repliesTo(agent);
  const now = asks.findIndex(({ id }) => id === at);
  const answers = asks.flatMap(({ id }, index) => {
    const reply = picked[id];
    const text = reply?.text.trim() ?? "";
    return reply !== undefined && text !== "" && (!reply.own || index < now) ? [{ id, text }] : [];
  });
  if (answers.length === 0) {
    return;
  }
  try {
    await api.answer(agent, answers, crypto.randomUUID());
  } catch (error) {
    if (!(error instanceof Error) || error.message !== QUESTION_CLOSED) {
      throw error;
    }
  }
  forgetReplies(
    agent,
    answers.map(({ id }) => id),
  );
}
