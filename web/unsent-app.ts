import type { NeededApp, OwnApp } from "../src/connector-policy.ts";
import type { SenderSetup } from "../src/gmail-sender.ts";
import { onDeparture, ownerSignal } from "./owner.ts";

export type UnsentApp = {
  id: string;
  app: OwnApp;
} & (
  | { purpose: "send"; setup: SenderSetup }
  | { purpose: "agents"; service: string; setup: NeededApp }
);

let unsent: UnsentApp | undefined;

onDeparture(() => {
  unsent = undefined;
});

export const unsentApp = (): UnsentApp | undefined => unsent;

export function keepUnsentApp(form: UnsentApp | undefined): void {
  if (ownerSignal.aborted) {
    unsent = undefined;
    return;
  }
  unsent = form;
}
