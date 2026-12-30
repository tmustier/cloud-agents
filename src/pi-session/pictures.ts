import type { Conversation, EntryRecord, Harness } from "@earendil-works/pi-durable";

/** `target` with some members replaced. A class with private fields only works as its own `this`. */
function overriding<T extends object>(target: T, members: Partial<T>): T {
  return new Proxy(target, {
    get: (_, key) => {
      const own = Object.hasOwn(members, key);
      // oxlint-disable-next-line quality/no-reflect-get -- A proxy's trap gets every key, whatever its type.
      const value: unknown = Reflect.get(own ? members : target, key, own ? members : target);
      return !own && typeof value === "function" ? (value.bind(target) as unknown) : value;
    },
  });
}

/** `durable` as Pi reads it: Pi asks for one entry alone to show a picture in it, which then needs its data. */
export function withPictures(
  durable: Harness,
  withImageData: (entry: EntryRecord) => Promise<EntryRecord>,
): Harness {
  const conversation: Harness["conversation"] = async (id, context) => {
    const found = await durable.conversation(id, context);
    if (found === undefined) {
      return undefined;
    }
    const entries: Conversation["entries"] = async (query, limit, cursor, ctx) => {
      const page = await found.entries(query, limit, cursor, ctx);
      const one = query.minEntryId !== undefined && query.minEntryId === query.maxEntryId;
      return one ? { ...page, items: await Promise.all(page.items.map(withImageData)) } : page;
    };
    return overriding(found, { entries });
  };
  return overriding(durable, { conversation });
}
