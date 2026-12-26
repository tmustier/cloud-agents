import { Button, ButtonLink, Input, SegmentedControl } from "@earendil-works/elanor-react";
import { useCallback, useState } from "react";
import type { ConnectorStatusRow } from "../src/connector-policy.ts";
import { api } from "./api.ts";
import { useAction, useRead } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Act, Item, Part, ValueForm } from "./settings-part.tsx";

const ADDED_NAME = /^[a-z][a-z0-9-]{1,30}$/;

const MAY: ReadonlyArray<{ access: ConnectorStatusRow["access"]; label: string; about: string }> = [
  { access: "read", label: "Read only", about: "Agents get only its tools that read." },
  {
    access: "write",
    label: "Ask first",
    about: "Agents read freely. A tool that changes something waits for your approval.",
  },
  {
    access: "open",
    label: "No asking",
    about:
      "Agents read and change without asking. Only for a service where a wrong change is cheap.",
  },
];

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
    const { authUrl, signInUrl = authUrl, error } = await api.connect(id, key);
    if (error !== undefined) {
      throw new Error(error);
    }
    setLinks(({ [id]: _, ...rest }) =>
      signInUrl === undefined ? rest : { ...rest, [id]: signInUrl },
    );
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
        const link = isConnected(row) ? undefined : (links[row.id] ?? row.signInUrl ?? row.authUrl);
        return (
          <Item
            key={row.id}
            name={titleOf(row.id)}
            state={
              <>
                <span>{row.description}</span>
                {row.added !== undefined && (
                  <span>
                    {row.added}. {MAY.find(({ access }) => access === row.access)?.about}
                  </span>
                )}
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
                {(row.state !== "not connected" || row.added !== undefined) && (
                  <Act
                    label={row.added === undefined ? "Disconnect" : "Remove"}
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
            {row.takesAccounts === true && isConnected(row) && (
              <Accounts id={row.id} title={titleOf(row.id)} />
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
      {rows !== undefined &&
        (keyed === "" ? (
          <NewServer
            taken={new Set(rows.map(({ id }) => id))}
            onAdded={async (id, auth) => {
              if (auth === "oauth") {
                await connect(id);
              } else {
                await refresh();
              }
              setKeyed(auth === "oauth" ? undefined : id);
            }}
            onClose={() => setKeyed(undefined)}
          />
        ) : (
          <button type="button" className="plain add" onClick={() => setKeyed("")}>
            Add an MCP server
          </button>
        ))}
    </Part>
  );
}

/** The accounts one connection reaches, and signing in to one more. */
function Accounts({ id, title }: { id: string; title: string }) {
  const { value: accounts, problem, refresh } = useRead(useCallback(() => api.accounts(id), [id]));
  const [added, setAdded] = useState<{ link: string; beside: number }>();
  const link = added !== undefined && accounts?.length === added.beside ? added.link : undefined;
  return (
    <div className="fields">
      <Notice problem={problem} />
      {accounts?.map(({ email, isDefault }) => (
        <p key={email}>
          {email}
          {isDefault && accounts.length > 1 && <span className="quiet"> · used by default</span>}
        </p>
      ))}
      {link !== undefined && (
        <>
          <ButtonLink href={link} target="_blank" rel="noreferrer">
            Sign in to the other account
          </ButtonLink>
          <p className="quiet">
            Pick the other address there; it must be on {title} too. Then come back here.
          </p>
        </>
      )}
      {accounts !== undefined && link === undefined && (
        <div className="does">
          <Act
            label="Add another account"
            run={async () => {
              const { authUrl, signInUrl = authUrl } = await api.addAccount(id);
              if (signInUrl === undefined) {
                throw new Error(`${title} gave no link to sign in with`);
              }
              await refresh();
              setAdded({ link: signInUrl, beside: accounts.length });
            }}
          />
        </div>
      )}
    </div>
  );
}

/** A server of your own: where it is, how to sign in to it, and what agents may do there. */
function NewServer({
  taken,
  onAdded,
  onClose,
}: {
  taken: ReadonlySet<string>;
  onAdded: (id: string, auth: "oauth" | "bearer") => Promise<void>;
  onClose: () => void;
}) {
  const action = useAction();
  const [id, setId] = useState("");
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [auth, setAuth] = useState<"oauth" | "bearer">("oauth");
  const [access, setAccess] = useState<ConnectorStatusRow["access"]>("write");
  const why = !ADDED_NAME.test(id)
    ? "Name it with lower-case letters, digits and hyphens, a letter first."
    : taken.has(id)
      ? "There is a connection of that name."
      : undefined;
  const isReady = why === undefined && /^https:\/\/\S+\.\S+/.test(url.trim()) && !action.pending;
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(async () => {
          await api.addConnector(id, { url: url.trim(), description, auth, access });
          await onAdded(id, auth);
        });
      }}
    >
      <label>
        <span>Name, which begins its tools’ names</span>
        <Input
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="sentry"
          value={id}
          onChange={(event) => setId(event.target.value.trim().toLowerCase())}
          autoFocus
        />
      </label>
      <label>
        <span>Address of the MCP server</span>
        <Input
          type="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="https://mcp.sentry.dev/mcp"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
      </label>
      <label>
        <span>What it is for, as agents read it when they look for tools</span>
        <Input
          autoComplete="off"
          placeholder="Sentry issues, errors and traces"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
      </label>
      <SegmentedControl.Root
        aria-label="How to sign in to it"
        value={[auth]}
        onValueChange={([next]) => {
          if (next !== undefined) {
            setAuth(next === "bearer" ? "bearer" : "oauth");
          }
        }}
      >
        <SegmentedControl.Item value="oauth">Sign in with a link</SegmentedControl.Item>
        <SegmentedControl.Item value="bearer">API key</SegmentedControl.Item>
      </SegmentedControl.Root>
      <SegmentedControl.Root
        aria-label="What agents may do there"
        value={[access]}
        onValueChange={([next]) => {
          const picked = MAY.find((one) => one.access === next);
          if (picked !== undefined) {
            setAccess(picked.access);
          }
        }}
      >
        {MAY.map((one) => (
          <SegmentedControl.Item key={one.access} value={one.access}>
            {one.label}
          </SegmentedControl.Item>
        ))}
      </SegmentedControl.Root>
      <p className="quiet">{MAY.find((one) => one.access === access)?.about}</p>
      {id !== "" && why !== undefined && <p className="quiet">{why}</p>}
      <Notice problem={action.problem} />
      <div className="does">
        <Button type="submit" disabled={!isReady}>
          Add
        </Button>
        <button type="button" className="plain" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
