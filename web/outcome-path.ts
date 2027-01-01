import type { JsonObject } from "@earendil-works/pi-durable";

/** The words of the API's own paths. Anything else in one is an id or a name, which the recorder leaves out. */
const WORDS = new Set(
  `agents messages settings name compact skip abort retry stop stop-sandbox archive restore pin later desktop voice
  watches schedules portals sharing project profile given said approvals secrets credentials connectors accounts sender
  sign-in projects profiles providers logins users files parts whole workspace details sandbox-provider cost-settings
  cost-projects pin-order plan-prices transcribe call sample logout`.split(/\s+/),
);

/** What was sent and took effect, such as `POST /agents/:id/archive`, without the ids and names in its path. */
export function outcomeOf({ method, path }: JsonObject): string {
  const [whole = ""] = String(path).split(/[?#]/, 1);
  const said = whole.split("/").map((part, at) => (at === 0 || WORDS.has(part) ? part : ":id"));
  return `${String(method)} ${said.join("/")}`;
}
