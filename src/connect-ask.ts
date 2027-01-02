import { isPurpose, PURPOSES } from "./keep-secret.ts";
import type { Purpose } from "./keep-secret.ts";
import { isJsonObject } from "./parse.ts";

export type ConnectAsk = {
  connector: string;
  purpose: Purpose;
  service?: string;
  serviceId?: string;
  client?: string;
};

export const CONNECT_ASK_PARAMETERS = {
  type: "object",
  description:
    "For a sign-in that needs your owner, such as with their password or passkey, or one the service ended: they get a card with one button to the service's sign-in, on any device, and a message tells you once it worked. Without options, pick, shows and secret.",
  required: ["connector", "for"],
  properties: {
    connector: { type: "string", description: "The connection, such as gmail." },
    for: {
      type: "string",
      enum: [...PURPOSES],
      description:
        "agents: the connection agents use. send: the Send button of emails they approve.",
    },
  },
} as const;

export function parseConnectAsk(value: unknown): ConnectAsk {
  if (!isJsonObject(value) || typeof value["connector"] !== "string") {
    throw new Error("connect is an object with connector and for");
  }
  const purpose = value["for"];
  if (!isPurpose(purpose)) {
    throw new Error("for is agents or send");
  }
  return { connector: value["connector"].trim(), purpose };
}
