import type { Connector, ConnectorStatusRow } from "../src/connector-policy.ts";

/** After a change only GET /connectors knows how many tools that access allows. */
export type Connection =
  | ConnectorStatusRow
  | Omit<ConnectorStatusRow, "tools" | "offered" | "approval">;

/** Whether it stands among your connections, also when it is not signed in yet; a built-in one only once it is. */
export const isListed = (row: Connection): boolean =>
  row.state !== "not connected" || row.added !== undefined;

export function addedConnection({
  id,
  url,
  auth,
  access,
  description,
  service,
  account,
  accountTools,
}: Connector): Connection {
  return {
    id,
    added: url,
    auth,
    access,
    description,
    state: "not connected",
    ...(service !== undefined && { service }),
    ...(account !== undefined && { account }),
    ...(accountTools !== undefined && { takesAccounts: true }),
    ...(service === "gmail" && { sender: null }),
  };
}

export function withoutCounts(row: Connection): Connection {
  if (!("tools" in row)) {
    return row;
  }
  const { tools: _tools, offered: _offered, approval: _approval, ...rest } = row;
  return rest;
}

export function withState(row: Connection, state: string): Connection {
  const { authUrl: _url, error: _error, recovery: _recovery, ...rest } = withoutCounts(row);
  return { ...rest, state };
}
