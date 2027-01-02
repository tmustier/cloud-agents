import type { Context } from "@earendil-works/chord/context";
import { configure } from "@earendil-works/pi-durable";
import type { ConversationId, Cursor, Harness } from "@earendil-works/pi-durable";

export async function removeTurnLimits(pi: Harness, context: Context): Promise<void> {
  await pi.commit(async (tx) => {
    const ids: Array<ConversationId> = [];
    let cursor: Cursor | undefined;
    do {
      const page = await tx.scanConversations({}, 100, cursor);
      ids.push(...page.items.map(({ id }) => id));
      cursor = page.next;
    } while (cursor !== undefined);
    for (const id of ids) {
      await configure(tx, id, { maxTurns: null });
    }
  }, context);
}
