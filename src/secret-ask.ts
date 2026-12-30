import type { JsonObject } from "@earendil-works/pi-durable";
import { isJsonObject } from "./parse.ts";
import { parseSecretUse, SECRET_NAME } from "./secrets.ts";
import type { SecretUse } from "./secrets.ts";

/** A secret an agent asks its owner for, with all but its value, which they fill in on a form beside the question. */
export type SecretAsk = {
  name: string;
  use: SecretUse;
  /** The page where its owner makes or finds the value. */
  link?: string;
};

export const SECRET_ASK_PARAMETERS = {
  type: "object",
  description:
    "For a secret you need: its owner gets a form in place of options, filled in with what you give here, and adds only the value, which you never see. They can change the rest first. Once it is saved, the answer says so. Goes without options, pick and shows. Giving the name of a secret that is there already replaces it, such as one that ran out.",
  required: ["name", "kind"],
  properties: {
    name: { type: "string", description: "Like an environment variable, such as STRIPE_KEY." },
    kind: {
      type: "string",
      enum: ["request", "env", "card", "text"],
      description:
        "request: added to HTTPS requests to `hosts` outside your sandbox, so you can use it but not read it. env: the value itself in your sandbox's environment, for a tool that must hold it. card: a payment card, for type_secret. text: one line of text for web forms, for type_secret.",
    },
    hosts: {
      type: "array",
      items: { type: "string" },
      description:
        "For request: where it is sent, such as api.stripe.com, *.example.com or example.com/v1.",
    },
    header: {
      type: "string",
      description:
        "For request: the header it goes in, with {secret} for the value. Default: Authorization: Bearer {secret}.",
    },
    basicUser: {
      type: "string",
      description: "For request, instead of header: the user name of Basic authentication.",
    },
    link: {
      type: "string",
      description:
        "The https address of the page where your owner makes or finds the value, which the form links to. Say in `why` what to choose there.",
    },
  },
} as const;

export const HEADLESS_SECRET_PARAMETERS = {
  ...SECRET_ASK_PARAMETERS,
  properties: {
    ...SECRET_ASK_PARAMETERS.properties,
    kind: {
      type: "string",
      enum: ["request", "env"],
      description:
        "request: added to HTTPS requests to hosts outside your sandbox. env: the value itself in your sandbox's environment.",
    },
  },
} as const;

/** How agents use a secret, from the arguments of a tool. Throws an Error saying what is wrong. */
export function parseAskedUse(given: JsonObject): SecretUse {
  switch (given["kind"]) {
    case "request": {
      const { hosts, header, basicUser } = given;
      if (!Array.isArray(hosts) || hosts.length === 0) {
        throw new Error("a secret of kind request needs hosts, such as api.stripe.com");
      }
      return parseSecretUse({
        kind: "proxy",
        hosts,
        ...(header !== undefined && { header }),
        ...(basicUser !== undefined && { basicUser }),
      });
    }
    case "env":
      return { kind: "env" };
    case "card":
    case "text":
      return parseSecretUse({ kind: "typed", form: given["kind"] });
    default:
      throw new Error("a secret's kind is request, env, card or text");
  }
}

function linkOf(value: unknown): string {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (url === null || url.protocol !== "https:") {
    throw new Error("a secret's link must be an https address");
  }
  return url.href;
}

/** Throws an Error saying what is wrong. */
export function parseSecretAsk(value: unknown): SecretAsk {
  if (!isJsonObject(value)) {
    throw new Error("secret is an object with a name and a kind");
  }
  const { name, link } = value;
  if (typeof name !== "string" || !SECRET_NAME.test(name)) {
    throw new Error("a secret is named like an environment variable: letters, digits and _");
  }
  return { name, use: parseAskedUse(value), ...(link !== undefined && { link: linkOf(link) }) };
}
