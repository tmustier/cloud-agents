import { Button, ButtonLink } from "@earendil-works/elanor-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ConnectorStatusRow, NeededApp, OwnApp } from "../src/connector-policy.ts";
import { api } from "./api.ts";
import type { Directory } from "./api.ts";
import { ServiceDirectory, ServiceIcon } from "./connector-directory.tsx";
import { AccessPicker, AccountForm, OwnAppForm, ServerForm } from "./connector-forms.tsx";
import { go, useAction, useRead } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Act, Part, ValueForm } from "./settings-part.tsx";

// agent-default (not a user rule): 2026-12-27 — how soon a connection that is being made is looked at again.
const AGAIN_MS = 2000;
const NO_SERVICES: Directory = { services: [], closed: [] };

/** On a phone's home screen a sign-in opens over the page, in a browser that may not be signed in to it. */
const isOnHomeScreen = window.matchMedia("(display-mode: standalone)").matches;

const serviceOf = (row: ConnectorStatusRow): string => row.service ?? row.id;
const isConnected = ({ state }: ConnectorStatusRow): boolean => state === "ready";
const isSettled = ({ state }: ConnectorStatusRow): boolean =>
  ["ready", "authenticating", "failed", "not connected"].includes(state);

function stateOf(row: ConnectorStatusRow): string {
  switch (row.state) {
    case "ready":
      return {
        read: "Agents only read here",
        write: "Agents ask before they change something",
        open: "Agents read and change without asking",
      }[row.access];
    case "authenticating":
      return "Not signed in yet";
    case "failed":
      return "Couldn’t connect";
    case "not connected":
      return "Not connected";
    default:
      return "Connecting…";
  }
}

/** The name a second connection to a service has in its tools' names, from what its owner calls the account. */
function accountId(service: string, account: string, taken: ReadonlySet<string>): string {
  const slug = account
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");
  const base = `${service}-${slug === "" ? "2" : slug}`.slice(0, 28).replace(/-$/, "");
  for (let count = 1; ; count += 1) {
    const id = count === 1 ? base : `${base}-${count}`;
    if (!taken.has(id)) {
      return id;
    }
  }
}

/** The services agents reach through MCP: those connected, and a directory of the others. */
export function Connections() {
  const { value: rows, problem, refresh } = useRead(api.connectors);
  const { value: directory = NO_SERVICES, problem: noDirectory } = useRead(api.directory);
  const [needed, setNeeded] = useState<{ id: string; service: string; app: NeededApp }>();
  const [open, setOpen] = useState<string>();
  const [adding, setAdding] = useState<"service" | "server">();
  const top = useRef<HTMLDivElement>(null);
  const [arrived] = useState(() => new URLSearchParams(location.search).get("connected"));

  useEffect(() => {
    if (arrived !== null && rows !== undefined && location.search !== "") {
      top.current?.scrollIntoView({ block: "start" });
      go("/settings", true);
    }
  }, [arrived, rows]);

  const isWaiting = rows?.some((row) => !isSettled(row)) === true;
  useEffect(() => {
    if (!isWaiting) {
      return undefined;
    }
    const timer = setInterval(() => void refresh(), AGAIN_MS);
    return () => clearInterval(timer);
  }, [isWaiting, refresh]);

  const names = new Map(directory.services.map(({ id, name }) => [id, name]));
  const nameOf = (row: ConnectorStatusRow) => {
    const service = names.get(serviceOf(row)) ?? serviceOf(row);
    return row.account === undefined ? service : `${service} · ${row.account}`;
  };
  const isInDirectory = (id: string) => adding === "service" && needed?.id === id && names.has(id);
  const mine = rows?.filter(
    (row) => (row.state !== "not connected" || row.added !== undefined) && !isInDirectory(row.id),
  );
  const taken = new Set(rows?.map(({ id }) => id));

  /** Goes to the sign-in at once when there is one. */
  const connect = async (
    row: { id: string; service: string },
    of?: { key?: string; app?: OwnApp | "other" },
  ) => {
    const { authUrl, needsApp, error } = await api.connect(row.id, {
      ...of,
      returns: !isOnHomeScreen,
    });
    if (error !== undefined) {
      throw new Error(error);
    }
    if (needsApp !== undefined) {
      setNeeded({ ...row, app: needsApp });
      await refresh();
      return;
    }
    setNeeded(undefined);
    if (authUrl !== undefined) {
      location.assign(authUrl);
    } else {
      setAdding(undefined);
    }
    await refresh();
  };

  /** Adds a service first, unless it is built in; one that turns us away leaves nothing behind. */
  const connectService = async (service: string, account?: string) => {
    const id = account === undefined ? service : accountId(service, account, taken);
    const isNew = !taken.has(id);
    if (isNew) {
      await api.addConnector(id, { service, ...(account !== undefined && { account }) });
    }
    try {
      await connect({ id, service });
    } catch (error) {
      if (isNew) {
        await api.disconnect(id);
      }
      throw error;
    }
  };

  const appForm = (row: { id: string; service: string }) =>
    needed?.id === row.id && (
      <OwnAppForm
        needed={needed.app}
        give={(app) => connect(row, { app })}
        onClose={() => {
          setNeeded(undefined);
          void api.disconnect(row.id).then(refresh);
        }}
      />
    );

  return (
    <Part
      title="Connections"
      about="Agents use these as you. They load a connection’s tools when a task needs them, and never hold its sign-in."
    >
      <div ref={top} />
      <Notice problem={problem ?? noDirectory} />
      {rows === undefined && problem === undefined && <p className="quiet">Loading…</p>}
      {arrived !== null && rows?.some((row) => row.id === arrived && isConnected(row)) === true && (
        <p role="status">
          {names.get(arrived) ?? arrived} is connected. New agents have it from now on.
        </p>
      )}
      {mine?.map((row) => (
        <div className="item" role="group" aria-label={nameOf(row)} key={row.id}>
          <div className="service">
            <ServiceIcon id={serviceOf(row)} />
            <span className="what">
              <strong>{nameOf(row)}</strong>
              <span className="quiet">{stateOf(row)}</span>
            </span>
            {(isConnected(row) || !isSettled(row)) && (
              <button
                type="button"
                className="plain"
                aria-label={`Manage ${nameOf(row)}`}
                aria-expanded={open === row.id}
                onClick={() => setOpen(open === row.id ? undefined : row.id)}
              >
                {open === row.id ? "Close" : "Manage"}
              </button>
            )}
          </div>
          {!isConnected(row) && isSettled(row) && (
            <Unfinished
              row={row}
              title={nameOf(row)}
              connect={(key) =>
                connect({ id: row.id, service: serviceOf(row) }, key === undefined ? {} : { key })
              }
              remove={async () => {
                await api.disconnect(row.id);
                await refresh();
              }}
            />
          )}
          {appForm({ id: row.id, service: serviceOf(row) })}
          {open === row.id && (
            <Manage
              row={row}
              title={names.get(serviceOf(row)) ?? row.id}
              refresh={refresh}
              addAccount={
                row.takesAccounts !== true && names.has(serviceOf(row))
                  ? (account) => connectService(serviceOf(row), account)
                  : undefined
              }
              onClose={() => setOpen(undefined)}
            />
          )}
        </div>
      ))}
      {rows !== undefined && adding === "service" && (
        <ServiceDirectory
          directory={directory}
          connected={new Set(mine?.map(({ id }) => id))}
          connect={async (id) => {
            const row = rows.find((one) => one.id === id);
            if (row?.auth === "bearer") {
              setOpen(`key/${id}`);
              return;
            }
            await connectService(id);
          }}
          form={(id) =>
            appForm({ id, service: id }) ||
            (open === `key/${id}` && (
              <ValueForm
                label={`${names.get(id) ?? id} API key`}
                save={(key) => connect({ id, service: id }, { key })}
                onClose={() => setOpen(undefined)}
              />
            ))
          }
          onClose={() => setAdding(undefined)}
        />
      )}
      {rows !== undefined && adding === "server" && (
        <ServerForm
          taken={taken}
          add={async ({ id, ...of }) => {
            await api.addConnector(id, of);
            if (of.auth === "oauth") {
              try {
                await connect({ id, service: id });
              } catch (error) {
                await api.disconnect(id);
                await refresh();
                throw error;
              }
            } else {
              await refresh();
            }
            setAdding(undefined);
          }}
          onClose={() => setAdding(undefined)}
        />
      )}
      {rows !== undefined && adding === undefined && (
        <div className="does">
          <Button hierarchy="secondary" onClick={() => setAdding("service")}>
            Add a connection
          </Button>
          <button type="button" className="plain" onClick={() => setAdding("server")}>
            Add one by its address
          </button>
        </div>
      )}
    </Part>
  );
}

/** One that waits for its sign-in or key, or whose server could not be reached. */
function Unfinished({
  row,
  title,
  connect,
  remove,
}: {
  row: ConnectorStatusRow;
  title: string;
  connect: (key?: string) => Promise<void>;
  remove: () => Promise<void>;
}) {
  const [isKeyed, setKeyed] = useState(false);
  return (
    <>
      <div className="does">
        {row.auth === "bearer" ? (
          <button type="button" className="plain" onClick={() => setKeyed(!isKeyed)}>
            Set the key
          </button>
        ) : (
          <Act label={row.state === "failed" ? "Try again" : "Sign in"} run={() => connect()} />
        )}
        <Act label="Remove" run={remove} />
      </div>
      {isKeyed && (
        <ValueForm label={`${title} API key`} save={connect} onClose={() => setKeyed(false)} />
      )}
    </>
  );
}

/** What can be changed about a connection that works. */
function Manage({
  row,
  title,
  refresh,
  addAccount,
  onClose,
}: {
  row: ConnectorStatusRow;
  title: string;
  refresh: () => Promise<void>;
  /** Adds another connection to the same service. */
  addAccount?: (account: string) => Promise<void>;
  onClose: () => void;
}) {
  const access = useAction();
  const [isNaming, setNaming] = useState(false);
  const isBuiltIn = row.added === undefined;
  return (
    <div className="fields">
      {!isBuiltIn && (
        <AccessPicker
          value={row.access}
          onPick={(picked) =>
            void access.run(async () => {
              await api.addConnector(row.id, { access: picked });
              await refresh();
            })
          }
        />
      )}
      <Notice problem={access.problem} />
      {row.takesAccounts === true && <Accounts id={row.id} title={title} />}
      <p className="quiet">
        Agents get {row.offered === row.tools ? "all" : `${row.offered} of`} its {row.tools} tools
        {row.approval === 0 ? "" : `; ${row.approval} wait for your approval`}.
        {row.added !== undefined && row.service === undefined && ` It is at ${row.added}.`}
      </p>
      {isNaming && addAccount !== undefined ? (
        <AccountForm
          title={title}
          add={async (account) => {
            await addAccount(account);
            onClose();
          }}
          onClose={() => setNaming(false)}
        />
      ) : (
        <div className="does">
          {addAccount !== undefined && (
            <button type="button" className="plain" onClick={() => setNaming(true)}>
              Add another account
            </button>
          )}
          <Act
            label="Disconnect"
            isRisky
            run={async () => {
              await api.disconnect(row.id);
              onClose();
              await refresh();
            }}
          />
        </div>
      )}
    </div>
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
              const { authUrl } = await api.addAccount(id);
              if (authUrl === undefined) {
                throw new Error(`${title} gave no link to sign in with`);
              }
              await refresh();
              setAdded({ link: authUrl, beside: accounts.length });
            }}
          />
        </div>
      )}
    </div>
  );
}
