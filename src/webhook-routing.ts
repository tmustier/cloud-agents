import { normalizeOwnerId } from "./auth";
import type { UserRecord } from "./auth";

const denied = () => Response.json({ error: "unauthorised" }, { status: 401 });

export async function routeToOwner(
  segment: string,
  defaultOwner: string,
  lookup: (owner: string) => Promise<Pick<UserRecord, "owner" | "disabledAt"> | undefined>,
  deliver: (owner: string) => Promise<Response>,
): Promise<Response> {
  let owner: string;
  try {
    owner = decodeURIComponent(segment);
    if (owner !== defaultOwner && normalizeOwnerId(owner) !== owner) {
      return denied();
    }
  } catch {
    return denied();
  }
  if (owner !== defaultOwner) {
    const user = await lookup(owner);
    if (user?.owner !== owner || user.disabledAt !== undefined) {
      return denied();
    }
  }
  return deliver(owner);
}
