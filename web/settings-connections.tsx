import { ButtonLink } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { ConnectorStatusRow } from "../src/connector-policy.ts";
import { api } from "./api.ts";
import { useRead } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Act, Item, Part, ValueForm } from "./settings-part.tsx";

const titleOf = (id: string): string => `${id.slice(0, 1).toUpperCase()}${id.slice(1)}`;

const isConnected = ({ state }: ConnectorStatusRow): boolean => state === "ready";

function stateOf(row: ConnectorStatusRow): string {
  if (isConnected(row)) {
    const tools =
      row.offered === row.tools ? `its ${row.tools}` : `${row.offered} of its ${row.tools}`;
    const waits = row.approval === 0 ? "" : `, ${row.approval} of them after your approval`;
    return `Connected. Agents get ${tools} tools${waits}`;
  }
  if (row.state === "authenticating") {
    return "Waits for you to sign in";
  }
  if (row.state === "not connected") {
    return "Not connected";
  }
  return row.state === "failed" ? "Couldn’t connect" : "Connecting…";
}

/** The services agents reach through MCP, and connecting or disconnecting each. */
export function Connections() {
  const { value: rows, problem, refresh } = useRead(api.connectors);
  const [links, setLinks] = useState<Readonly<Record<string, string>>>({});
  const [keyed, setKeyed] = useState<string>();
  const connect = async (id: string, key?: string) => {
    const { authUrl, error } = await api.connect(id, key);
    if (error !== undefined) {
      throw new Error(error);
    }
    setLinks(({ [id]: _, ...rest }) => (authUrl === undefined ? rest : { ...rest, [id]: authUrl }));
    await refresh();
  };
  return (
    <Part
      title="Connections"
      about="Agents use these as you. They load a connection’s tools when a task needs them, and never hold its sign-in."
    >
      <Notice problem={problem} />
      {rows === undefined && problem === undefined && <p className="quiet">Loading…</p>}
      {rows?.map((row) => {
        const link = isConnected(row) ? undefined : (links[row.id] ?? row.authUrl);
        return (
          <Item
            key={row.id}
            name={titleOf(row.id)}
            state={
              <>
                <span>{row.description}</span>
                <span>{stateOf(row)}.</span>
              </>
            }
            acts={
              <>
                {row.auth === "bearer" ? (
                  <button
                    type="button"
                    className="plain"
                    onClick={() => setKeyed(keyed === row.id ? undefined : row.id)}
                  >
                    {isConnected(row) ? "Replace the key" : "Connect"}
                  </button>
                ) : (
                  <Act
                    label={isConnected(row) ? "Connect again" : "Connect"}
                    run={() => connect(row.id)}
                  />
                )}
                {row.state !== "not connected" && (
                  <Act
                    label="Disconnect"
                    isRisky
                    run={async () => {
                      await api.disconnect(row.id);
                      setLinks(({ [row.id]: _, ...rest }) => rest);
                      await refresh();
                    }}
                  />
                )}
              </>
            }
          >
            {link !== undefined && (
              <div className="fields">
                <ButtonLink href={link} target="_blank" rel="noreferrer">
                  Sign in to {titleOf(row.id)}
                </ButtonLink>
                <p className="quiet">Come back here afterwards.</p>
              </div>
            )}
            {keyed === row.id && (
              <ValueForm
                label={`${titleOf(row.id)} API key`}
                save={(key) => connect(row.id, key)}
                onClose={() => setKeyed(undefined)}
              />
            )}
          </Item>
        );
      })}
    </Part>
  );
}
