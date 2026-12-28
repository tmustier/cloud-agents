import type { ConnectorStatusRow } from "../src/connector-policy.ts";

/** Whether it stands among your connections, also when it is not signed in yet; a built-in one only once it is. */
export const isListed = (row: ConnectorStatusRow): boolean =>
  row.state !== "not connected" || row.added !== undefined;
