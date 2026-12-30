import { isPurpose, PURPOSES } from "./keep-secret.ts";
import type { Purpose } from "./keep-secret.ts";
import { isJsonObject } from "./parse.ts";

/** A sign-in at a service that an agent asks its owner to do, with one press and then at the service. */
export type ConnectAsk = {
  connector: string;
  purpose: Purpose;
  /** The name of the service, once `Control` has looked the connection up. */
  service?: string;
  /** Which of the directory it is. */
  serviceId?: string;
  /** The ID of the app it goes through, which is no secret. */
  client?: string;
};

export const CONNECT_ASK_PARAMETERS = {
  type: "object",
  description:
    "For a sign-in that needs your owner, such as when the service wants their password or passkey, or ended one they had: they get a card with one button that leads to the service's sign-in, on any device. A message tells you once it worked. Goes without options, pick, shows and secret.",
  required: ["connector", "for"],
  properties: {
    connector: { type: "string", description: "The connection, such as gmail." },
    for: { type: "string", enum: [...PURPOSES], description: "As for connect_account." },
  },
} as const;

/** Throws an Error saying what is wrong. */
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
