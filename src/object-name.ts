/** Where `agents/lifecycle` looks for a name the runtime leaves out. */
const KEPT_NAME = "__ps_name";

interface NamedObject {
  readonly id: { readonly name?: string | undefined };
  readonly storage: {
    readonly kv: { get(key: string): string | undefined; put(key: string, value: string): void };
  };
}

/**
 * The name this object was addressed by. The runtime can start an object without it
 * (https://github.com/cloudflare/workerd/issues/9017), so the object keeps the name it was once given.
 */
export function objectName(ctx: NamedObject): string | undefined {
  const kept = ctx.storage.kv.get(KEPT_NAME);
  const name = ctx.id.name;
  if (name === undefined) {
    return kept;
  }
  if (kept !== name) {
    ctx.storage.kv.put(KEPT_NAME, name);
  }
  return name;
}
