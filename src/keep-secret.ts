/** Secrets the platform takes off a web page for an agent, which never reads them. Pure, so tests can use it. */
import { isJsonObject } from "./parse.ts";
import { parseAskedUse, SECRET_ASK_PARAMETERS } from "./secret-ask.ts";
import { SECRET_NAME } from "./secrets.ts";
import type { SecretUse } from "./secrets.ts";
import { siteOf } from "./typed-secrets.ts";

/** What a sign-in at a service is for: `agents` reach it there, or what its owner approves goes out through it. */
export const PURPOSES = ["agents", "send"] as const;
export type Purpose = (typeof PURPOSES)[number];

export const isPurpose = (value: unknown): value is Purpose =>
  PURPOSES.some((one) => one === value);

/** Where a value goes: among the owner's secrets, or to a connection, as the secret of the app that its sign-in uses. */
export type KeepIn =
  | { kind: "secret"; name: string; use?: SecretUse }
  | { kind: "app"; connector: string; purpose: Purpose };

/** What the sandbox does: finds the value beside `label` on a page of `site`, after it pressed a button if need be. */
export type Taking = { site: string; press?: string; label: string; idLabel?: string };

export type Keeping = { from: Taking; to: KeepIn };

export const KEEP_SECRET = "keep_secret";

const { name, hosts, header, basicUser } = SECRET_ASK_PARAMETERS.properties;

export const KEEP_SECRET_TOOL = {
  name: KEEP_SECRET,
  description:
    "Have the platform take a secret off the page open in your sandbox's Chrome and keep it for your owner, such as an API key or an OAuth client's secret that a website shows once. You never see it: it doesn't pass through your output, and the page shows dots in its place. Fill in everything first, but leave the button that makes the secret to this call: name it in `press`, or reading the page afterwards would put the secret in your transcript. Keep it under a `name`, as one of your owner's secrets, or as the `app` of a connection. A name that is there already gets the new value, and is used as before.",
  parameters: {
    type: "object",
    required: ["site", "label", "reason"],
    properties: {
      reason: {
        type: "string",
        description:
          "What your owner reads on the card when this waits for their yes, away from this conversation and maybe hours later: what the secret is for and what their yes sets off.",
      },
      site: {
        type: "string",
        description:
          "The site of the page, as its address shows it, such as console.cloud.google.com.",
      },
      press: {
        type: "string",
        description:
          "The words on the button that makes or shows the secret, such as Create. The platform presses it. Leave it out when the page shows the secret already.",
      },
      label: {
        type: "string",
        description: "The words beside the secret on the page, such as Client secret.",
      },
      name: { ...name, description: `${name.description} To keep it as a secret, with \`kind\`.` },
      kind: {
        type: "string",
        enum: ["request", "env", "text"],
        description:
          "For a new name. request: added to HTTPS requests to `hosts` outside your sandbox, so you can use it but not read it. env: the value itself in your sandbox's environment, for a tool that must hold it. text: one line of text, typed into web forms by type_secret.",
      },
      hosts,
      header,
      basicUser,
      app: {
        type: "object",
        description:
          "In place of `name`: the app that a connection's sign-in goes through. connect_account then signs in with it.",
        required: ["connector", "for", "idLabel"],
        properties: {
          connector: { type: "string", description: "The connection, such as gmail." },
          for: {
            type: "string",
            enum: [...PURPOSES],
            description: "As for connect_account.",
          },
          idLabel: {
            type: "string",
            description: "The words beside the app's ID on the same page, such as Client ID.",
          },
        },
      },
    },
  },
} as const;

const given = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

/** Reads the arguments of `keep_secret`: an Error says what is wrong with them. */
export function parseKeeping(args: unknown): Keeping | Error {
  if (!isJsonObject(args)) {
    return new Error("Give site, label, and either name or app.");
  }
  const site = given(args["site"]);
  const host = site === undefined ? undefined : siteOf(site);
  const label = given(args["label"]);
  const press = given(args["press"]);
  if (host === undefined || label === undefined) {
    return new Error("Give the site of the page, and in label the words beside the secret.");
  }
  const from = { site: host, label, ...(press !== undefined && { press }) };
  const { app, kind } = args;
  const secret = given(args["name"]);
  if ((app === undefined) === (secret === undefined)) {
    return new Error("Give either name, to keep it as a secret, or app, for a connection.");
  }
  if (secret !== undefined) {
    if (!SECRET_NAME.test(secret)) {
      return new Error("A secret is named like an environment variable: letters, digits and _.");
    }
    if (kind === "card") {
      return new Error("A payment card can't be kept from a page. kind is request, env or text.");
    }
    try {
      const use = kind === undefined ? undefined : parseAskedUse(args);
      return { from, to: { kind: "secret", name: secret, ...(use !== undefined && { use }) } };
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error));
    }
  }
  if (!isJsonObject(app)) {
    return new Error("app is an object with connector, for and idLabel.");
  }
  const connector = given(app["connector"]);
  const idLabel = given(app["idLabel"]);
  const purpose = app["for"];
  if (connector === undefined || idLabel === undefined || !isPurpose(purpose)) {
    return new Error("app needs connector, for (agents or send) and idLabel.");
  }
  return { from: { ...from, idLabel }, to: { kind: "app", connector, purpose } };
}

/** What the sandbox sends for a ticket. */
export type Kept = { secret: string; id?: string };

export function parseKept(value: unknown): Kept | undefined {
  if (!isJsonObject(value)) {
    return undefined;
  }
  const { secret, id } = value;
  return typeof secret === "string" && secret !== "" && (id === undefined || typeof id === "string")
    ? { secret, ...(id !== undefined && { id }) }
    : undefined;
}
