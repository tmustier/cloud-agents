import type { EgressLogEntry } from "./egress-policy";

export function logEgress(
  control: { recordEgress(entry: EgressLogEntry): Promise<void> },
  entry: EgressLogEntry,
): Promise<void> {
  // oxlint-disable-next-line no-console -- Cloudflare Workers Observability ingests structured JSON from console.log.
  console.log(JSON.stringify({ event: "sandbox_egress", ...entry }));
  return control.recordEgress(entry);
}
