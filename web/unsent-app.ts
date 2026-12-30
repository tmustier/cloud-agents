import type { NeededApp, OwnApp } from "../src/connector-policy.ts";
import type { SenderSetup } from "../src/gmail-sender.ts";

/** A form for an app's ID and secret that was opened and not sent yet. */
export type UnsentApp = {
  /** The connection it is for. */
  id: string;
  app: OwnApp;
} & (
  | { purpose: "send"; setup: SenderSetup }
  | { purpose: "agents"; service: string; setup: NeededApp }
);

/** Only in memory, as it holds a secret: long enough to fetch the other half from a chat, and gone after a reload. */
let unsent: UnsentApp | undefined;

export const unsentApp = (): UnsentApp | undefined => unsent;

export function keepUnsentApp(form: UnsentApp | undefined): void {
  unsent = form;
}
