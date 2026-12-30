import listed from "./connector-directory.json" with { type: "json" };
import type { Connector } from "./connector-policy";

/** An MCP server that is connected with a press. */
export type Service = {
  readonly id: string;
  readonly name: string;
  readonly about: string;
  readonly url: string;
  readonly client?: Connector["client"];
  readonly free?: ReadonlyArray<string>;
};

/** A service that turns us away, so that looking for it says why. */
export type ClosedService = { readonly name: string; readonly why: string };

/** Where the owner makes the app that their sign-ins to a provider go through, for one that registers none by itself. */
export const APPS = {
  google: {
    name: "Google",
    setup:
      "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=web&isAgent=true",
    guide: "https://developers.google.com/workspace/guides/configure-mcp-servers",
  },
} as const;

const google = (
  id: string,
  name: string,
  about: string,
  host: string,
  scopes: ReadonlyArray<string>,
  free: ReadonlyArray<string> = [],
): Service => ({
  id,
  name,
  about,
  url: `https://${host}.googleapis.com/mcp/v1`,
  client: {
    app: "google",
    scope: scopes.map((scope) => `https://www.googleapis.com/auth/${scope}`).join(" "),
  },
  free,
});

// agent-default (not a user rule): 2026-12-27 — drafts wait for no approval, as in Superhuman.
const GMAIL_FREE = ["create_draft", "update_draft"];

const GOOGLE: ReadonlyArray<Service> = [
  google(
    "gmail",
    "Gmail",
    "Email: search, read, draft and send",
    "gmailmcp",
    ["gmail.readonly", "gmail.compose", "gmail.modify", "gmail.settings.basic"],
    GMAIL_FREE,
  ),
  google("google-calendar", "Google Calendar", "Events, invitations and free time", "calendarmcp", [
    "calendar",
  ]),
  google("google-drive", "Google Drive", "Files: search, read, create and share", "drivemcp", [
    "drive",
  ]),
  google("google-docs", "Google Docs", "Documents: read and edit", "docsmcp", [
    "drive",
    "documents",
  ]),
  google("google-sheets", "Google Sheets", "Spreadsheets: read and edit", "sheetsmcp", [
    "drive",
    "spreadsheets",
  ]),
  google("google-slides", "Google Slides", "Presentations: read and edit", "slidesmcp", [
    "drive",
    "presentations",
  ]),
  google("google-tasks", "Google Tasks", "Tasks and task lists", "tasksmcp", ["tasks"]),
  google("google-contacts", "Google Contacts", "People you know", "people", [
    "contacts.readonly",
    "directory.readonly",
    "userinfo.profile",
  ]),
];

/** Each of these led to its sign-in, or connected without one, from a Worker on 2026-12-27. */
export const SERVICES: ReadonlyArray<Service> = [...GOOGLE, ...listed];

/** The names of the built-in connectors, whose rules are in `connector-policy.ts`. */
const BUILT_IN = [
  { id: "granola", name: "Granola", about: "Meeting notes and transcripts" },
  { id: "linear", name: "Linear", about: "Issues and projects" },
  { id: "monaco", name: "Monaco", about: "CRM: accounts, deals and contacts" },
  { id: "notion", name: "Notion", about: "Pages and databases" },
  { id: "superhuman", name: "Superhuman", about: "Email and calendar, for several accounts" },
];

const ONLY_APPROVED = "It only lets in apps it has approved, and this isn’t one.";
const NEEDS_AN_APP = "It needs an app registered with it first, which isn’t set up here yet.";

const CLOSED: ReadonlyArray<ClosedService> = [
  ...["Canva", "Figma", "Gamma", "Intercom", "Lovable", "Square", "Vercel"].map((name) => ({
    name,
    why: ONLY_APPROVED,
  })),
  ...["Asana", "Box", "Dropbox", "HubSpot", "Slack", "Zoom"].map((name) => ({
    name,
    why: NEEDS_AN_APP,
  })),
  { name: "GitHub", why: "Agents already use GitHub with the key under Keys." },
];

/** A service as people know it; its id for a server that its owner added. */
export const serviceName = (id: string): string =>
  [...BUILT_IN, ...SERVICES].find((one) => one.id === id)?.name ?? id;

/** Its service, and which of the owner's accounts there when they gave it a name. */
export const accountName = ({
  id,
  service,
  account,
}: Pick<Connector, "id" | "service" | "account">): string =>
  `${serviceName(service ?? id)}${account === undefined ? "" : ` (${account})`}`;

/** What the page shows: every service by name, and why some can't be connected. */
export function directory() {
  const services = [
    ...BUILT_IN,
    ...SERVICES.map(({ id, name, about }) => ({ id, name, about })),
  ].sort((one, other) => one.name.localeCompare(other.name, "en"));
  return { services, closed: CLOSED };
}
