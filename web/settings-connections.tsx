import { ButtonLink } from "@earendil-works/elanor-react";
import { useEffect, useState } from "react";
import type { Connector, NeededApp, OwnApp } from "../src/connector-policy.ts";
import type { SenderSetup } from "../src/gmail-sender.ts";
import type { CredentialSummary } from "../src/protocol.ts";
import { answers } from "./answers.ts";
import { api } from "./api.ts";
import { canComeBack } from "./home-screen.tsx";
import type { Directory } from "./api.ts";
import { ServiceDirectory, ServiceIcon } from "./connector-directory.tsx";
import {
  ACCESS_LABELS,
  AccessPicker,
  AccountForm,
  OwnAppForm,
  SenderForm,
  ServerForm,
} from "./connector-forms.tsx";
import { addedConnection, isListed, withoutCounts, withState } from "./connector-rows.ts";
import type { Connection } from "./connector-rows.ts";
import { go, useAction, useAnswer, useStillHere } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { GitHub } from "./settings-keys.tsx";
import { Act, Group, Item, ValueForm } from "./settings-part.tsx";
import type { Answered } from "./question.ts";
import { keepUnsentApp, unsentApp } from "./unsent-app.ts";

// agent-default (not a user rule): 2026-12-27 — how soon a connection that is being made is looked at again.
const AGAIN_MS = 2000;
const NO_SERVICES: Directory = { services: [], closed: [] };

const serviceOf = (row: Connection): string => row.service ?? row.id;
/** What was typed into the form for its app before its owner left the page. */
const typedFor = (id: string, purpose: "agents" | "send"): OwnApp | undefined => {
  const unsent = unsentApp();
  return unsent?.id === id && unsent.purpose === purpose ? unsent.app : undefined;
};
const isConnected = ({ state }: Connection): boolean => state === "ready";
const isSettled = ({ state }: Connection): boolean =>
  ["ready", "authenticating", "failed", "not connected"].includes(state);

function stateOf(row: Connection): string {
  switch (row.state) {
    case "ready":
      return ACCESS_LABELS[row.access];
    case "authenticating":
    case "not connected":
      return row.auth === "bearer" ? "Add key" : "Sign in";
    case "failed":
      return row.recovery === "sign-in" ? "Sign in again" : "Couldn’t connect";
    default:
      return "Connecting…";
  }
}

const problemOf = ({ auth, error }: Connection): string =>
  error ??
  `Agents can’t use it yet: ${auth === "bearer" ? "it has no API key" : "its sign-in was never finished"}.`;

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

function changed(
  id: string,
  change: (row: Connection) => Connection | undefined,
  added?: Connector,
) {
  answers.connectors.change((rows) => {
    const all =
      added !== undefined && !rows.some((row) => row.id === id)
        ? [...rows, addedConnection(added)]
        : rows;
    return all.flatMap((row) => (row.id === id ? (change(row) ?? []) : row));
  });
  void answers.connectors.refresh();
}

async function disconnect(id: string) {
  await api.disconnect(id);
  changed(id, (row) => (row.added === undefined ? withState(row, "not connected") : undefined));
}

/** The services agents reach through MCP: those connected, and a directory of the others. */
export function Connections({
  connectors,
  directory: services,
  credentials,
}: {
  connectors: Answered<Array<Connection>>;
  directory: Answered<Directory>;
  credentials: Answered<Array<CredentialSummary>>;
}) {
  const stillHere = useStillHere();
  const { value: rows, refresh } = connectors;
  const { value: directory = NO_SERVICES, problem: noDirectory } = services;
  const [needed, setNeeded] = useState<{ id: string; service: string; app: NeededApp } | undefined>(
    () => {
      const unsent = unsentApp();
      return unsent?.purpose === "agents"
        ? { id: unsent.id, service: unsent.service, app: unsent.setup }
        : undefined;
    },
  );
  /** The one of the directory whose key is asked for. */
  const [keyed, setKeyed] = useState<string>();
  const [adding, setAdding] = useState<"service" | "server">();
  const [arrived] = useState(() => new URLSearchParams(location.search).get("connected"));
  const [sends] = useState(() => new URLSearchParams(location.search).get("sends"));
  const sender = rows?.find(({ id }) => id === sends)?.sender;

  useEffect(() => {
    if ((arrived !== null || sends !== null) && rows !== undefined && location.search !== "") {
      go("/settings/connections", true);
    }
  }, [arrived, sends, rows]);

  const isWaiting = rows?.some((row) => !isSettled(row)) === true;
  useEffect(() => {
    if (!isWaiting) {
      return undefined;
    }
    const timer = setInterval(() => {
      if (!document.hidden) {
        void refresh();
      }
    }, AGAIN_MS);
    return () => clearInterval(timer);
  }, [isWaiting, refresh]);

  const names = new Map(directory.services.map(({ id, name }) => [id, name]));
  const nameOf = (row: Connection) => names.get(serviceOf(row)) ?? serviceOf(row);
  const isInDirectory = (id: string) => adding === "service" && needed?.id === id && names.has(id);
  const mine = rows?.filter((row) => isListed(row) && !isInDirectory(row.id));
  const taken = new Set(rows?.map(({ id }) => id));

  /** Goes to the sign-in at once when there is one. */
  const connect = async (
    row: { id: string; service: string },
    of?: { key?: string; app?: OwnApp | "other" },
    added?: Connector,
  ) => {
    const { authUrl, needsApp, state, error } = await api.connect(row.id, {
      ...of,
      returns: canComeBack,
    });
    if (error !== undefined) {
      throw new Error(error);
    }
    changed(row.id, (current) => withState(current, state), added);
    if (!stillHere()) {
      return;
    }
    if (needsApp !== undefined) {
      setNeeded({ ...row, app: needsApp });
      return;
    }
    keepUnsentApp(undefined);
    setNeeded(undefined);
    if (authUrl !== undefined) {
      location.assign(authUrl);
    } else {
      setAdding(undefined);
    }
  };

  /** Adds a service first, unless it is built in; one that turns us away leaves nothing behind. */
  const connectService = async (service: string, account?: string) => {
    const id = account === undefined ? service : accountId(service, account, taken);
    const added = taken.has(id)
      ? undefined
      : await api.addConnector(id, { service, ...(account !== undefined && { account }) });
    await start({ id, service }, added);
  };

  const start = async (row: { id: string; service: string }, added?: Connector) => {
    try {
      await connect(row, undefined, added);
    } catch (error) {
      if (added !== undefined) {
        await disconnect(row.id);
      }
      throw error;
    }
  };

  const appForm = (row: { id: string; service: string }) =>
    needed?.id === row.id && (
      <OwnAppForm
        id={row.id}
        needed={needed.app}
        typed={typedFor(row.id, "agents")}
        onType={(app) => keepUnsentApp({ ...row, purpose: "agents", setup: needed.app, app })}
        give={(app) => connect(row, { app })}
        onClose={async () => {
          await disconnect(row.id);
          keepUnsentApp(undefined);
          setNeeded(undefined);
        }}
      />
    );

  const toggle = (which: "service" | "server") => () =>
    setAdding(adding === which ? undefined : which);

  return (
    <>
      <Notice problem={connectors.problem ?? noDirectory ?? credentials.problem} />
      {arrived !== null && rows?.some((row) => row.id === arrived && isConnected(row)) === true && (
        <p role="status">{names.get(arrived) ?? arrived} is connected. New agents can use it.</p>
      )}
      {typeof sender === "string" && (
        <p role="status">
          Emails you approve are now sent from {sender}, with their links unchanged.
        </p>
      )}
      <Group label="Connections">
        <GitHub credentials={credentials} />
        {mine?.map((row) => (
          <Item
            key={row.id}
            name={nameOf(row)}
            detail={row.account}
            value={stateOf(row)}
            isToDo={isSettled(row) && !isConnected(row)}
            icon={<ServiceIcon id={serviceOf(row)} />}
            startsOpen={typedFor(row.id, "send") !== undefined}
            below={appForm({ id: row.id, service: serviceOf(row) })}
          >
            {(close) =>
              isConnected(row) || !isSettled(row) ? (
                <Manage
                  row={row}
                  title={nameOf(row)}
                  addAccount={
                    row.takesAccounts !== true && names.has(serviceOf(row))
                      ? (account) => connectService(serviceOf(row), account)
                      : undefined
                  }
                  onClose={close}
                />
              ) : needed?.id === row.id ? null : (
                <>
                  {problemOf(row) !== stateOf(row) && <p className="quiet">{problemOf(row)}</p>}
                  <Unfinished
                    row={row}
                    connect={(key) =>
                      connect(
                        { id: row.id, service: serviceOf(row) },
                        key === undefined ? {} : { key },
                      )
                    }
                    remove={() => disconnect(row.id)}
                  />
                </>
              )
            }
          </Item>
        ))}
      </Group>
      {rows !== undefined && (
        <Group label="New connection">
          <Item name="Add app" isAdd isOpen={adding === "service"} onToggle={toggle("service")}>
            {() => (
              <ServiceDirectory
                directory={directory}
                connected={new Set(mine?.map(({ id }) => id))}
                connect={async (id) => {
                  const row = rows.find((one) => one.id === id);
                  if (row?.auth === "bearer") {
                    setKeyed(id);
                    return;
                  }
                  await connectService(id);
                }}
                form={(id) =>
                  appForm({ id, service: id }) ||
                  (keyed === id && (
                    <ValueForm
                      label={`${names.get(id) ?? id} API key`}
                      save={(key) => connect({ id, service: id }, { key })}
                      onSaved={() => setKeyed(undefined)}
                    />
                  ))
                }
              />
            )}
          </Item>
          <Item
            name="Add MCP server"
            isAdd
            isOpen={adding === "server"}
            onToggle={toggle("server")}
          >
            {(close) => (
              <ServerForm
                taken={taken}
                add={async ({ id, ...of }) => {
                  const added = await api.addConnector(id, of);
                  if (of.auth === "oauth") {
                    await start({ id, service: id }, added);
                  } else {
                    changed(id, (row) => row, added);
                  }
                  close();
                }}
              />
            )}
          </Item>
        </Group>
      )}
    </>
  );
}

/** One that waits for its sign-in or key, or whose server could not be reached. */
function Unfinished({
  row,
  connect,
  remove,
}: {
  row: Connection;
  connect: (key?: string) => Promise<void>;
  remove: () => Promise<void>;
}) {
  const removal = <Act label="Remove" run={remove} />;
  if (row.auth === "bearer") {
    return <ValueForm label="API key" save={connect} onSaved={() => {}} beside={removal} />;
  }
  return (
    <div className="does">
      <Act
        label={
          row.recovery === "sign-in"
            ? "Sign in again"
            : row.recovery === "retry"
              ? "Try again"
              : "Sign in"
        }
        run={() => connect()}
      />
      {removal}
    </div>
  );
}

/** What can be changed about a connection that works. */
function Manage({
  row,
  title,
  addAccount,
  onClose,
}: {
  row: Connection;
  title: string;
  /** Adds another connection to the same service. */
  addAccount?: (account: string) => Promise<void>;
  onClose: () => void;
}) {
  const access = useAction();
  const [requested, setRequested] = useState<Connection["access"]>();
  const [isNaming, setNaming] = useState(false);
  return (
    <div className="fields">
      <AccessPicker
        value={row.access}
        saving={access.pending ? requested : undefined}
        onPick={(picked) =>
          void access.run(async () => {
            setRequested(picked);
            const { access: saved } = await api.addConnector(row.id, { access: picked });
            changed(row.id, (current) => ({ ...withoutCounts(current), access: saved }));
          })
        }
      />
      <Notice problem={access.problem} />
      <p className="quiet">
        {"tools" in row && (
          <>
            {row.offered === row.tools ? row.tools : `${row.offered} of ${row.tools}`} tools
            {row.approval > 0 && ` · ${row.approval} ask first`}
          </>
        )}
        {row.added !== undefined &&
          row.service === undefined &&
          `${"tools" in row ? " · " : ""}${row.added}`}
      </p>
      {row.takesAccounts === true && <Accounts id={row.id} title={title} />}
      {row.sender !== undefined && <Sender id={row.id} address={row.sender ?? undefined} />}
      {isNaming && addAccount !== undefined ? (
        <AccountForm
          title={title}
          add={async (account) => {
            await addAccount(account);
            onClose();
          }}
        />
      ) : (
        <div className="does">
          {addAccount !== undefined && (
            <button type="button" className="plain" onClick={() => setNaming(true)}>
              Add another account
            </button>
          )}
          <Act label="Disconnect" isRisky run={() => disconnect(row.id)} />
        </div>
      )}
    </div>
  );
}

type SenderSetupPhase =
  | { readonly phase: "idle" }
  | { readonly phase: "needs_app"; readonly setup: SenderSetup };

/** Whether an email that its owner approves goes out through their own sign-in to Gmail. */
function Sender({ id, address }: { id: string; address: string | undefined }) {
  const stillHere = useStillHere();
  const [setupPhase, setSetupPhase] = useState<SenderSetupPhase>(() => {
    const unsent = unsentApp();
    return unsent?.purpose === "send" && unsent.id === id
      ? { phase: "needs_app", setup: unsent.setup }
      : { phase: "idle" };
  });
  const signIn = async (app?: OwnApp) => {
    const { authUrl, needsApp } = await api.connectSender(id, {
      ...(app !== undefined && { app }),
      returns: canComeBack,
    });
    if (!stillHere()) {
      return;
    }
    if (authUrl !== undefined) {
      keepUnsentApp(undefined);
      location.assign(authUrl);
    }
    setSetupPhase(
      needsApp !== undefined ? { phase: "needs_app", setup: needsApp } : { phase: "idle" },
    );
  };
  if (setupPhase.phase === "needs_app") {
    return (
      <SenderForm
        id={id}
        setup={setupPhase.setup}
        typed={typedFor(id, "send")}
        onType={(app) => keepUnsentApp({ id, purpose: "send", setup: setupPhase.setup, app })}
        give={signIn}
        onClose={() => {
          keepUnsentApp(undefined);
          setSetupPhase({ phase: "idle" });
        }}
      />
    );
  }
  return address === undefined ? (
    <>
      <p className="quiet">
        Google rewrites the links in emails that agents send. With your own Send button, the ones
        you approve keep their links.
      </p>
      <div className="does">
        <Act label="Set up the Send button" run={() => signIn()} />
      </div>
    </>
  ) : (
    <>
      <p className="quiet">
        Emails you approve are sent from {address}, with their links unchanged.
      </p>
      <div className="does">
        <Act label="Sign in again" run={() => signIn()} />
        <Act
          label="Remove the Send button"
          isRisky
          run={async () => {
            await api.disconnectSender(id);
            changed(id, (current) => ({ ...current, sender: null }));
          }}
        />
      </div>
    </>
  );
}

/** Explicit OAuth phase for adding another account to a multi-account connection. */
export type AccountAddPhase =
  | { readonly phase: "idle" }
  | {
      readonly phase: "awaiting_oauth";
      readonly link: string;
      readonly existingEmails: ReadonlySet<string>;
    };

/** Shows the OAuth link until an account not present when sign-in started appears. */
export function accountAddLink(
  phase: AccountAddPhase,
  accounts: ReadonlyArray<{ email: string }> | undefined,
): string | undefined {
  if (phase.phase !== "awaiting_oauth") {
    return undefined;
  }
  const hasNewAccount = accounts?.some(({ email }) => !phase.existingEmails.has(email)) === true;
  return hasNewAccount ? undefined : phase.link;
}

/** The accounts one connection reaches, and signing in to one more. */
function Accounts({ id, title }: { id: string; title: string }) {
  const { value: accounts, problem, refresh } = useAnswer(answers.accounts(id));
  const [addPhase, setAddPhase] = useState<AccountAddPhase>({ phase: "idle" });
  const link = accountAddLink(addPhase, accounts);
  return (
    <div className="fields">
      <Notice problem={problem} />
      {accounts?.map(({ email, isDefault }) => (
        <p key={email}>
          {email}
          {isDefault && accounts.length > 1 && <span className="quiet"> · default</span>}
        </p>
      ))}
      {link !== undefined && (
        <>
          <ButtonLink href={link} target="_blank" rel="noreferrer">
            Sign in to the other account
          </ButtonLink>
          <p className="quiet">Pick the other address there, then come back here.</p>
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
              setAddPhase({
                phase: "awaiting_oauth",
                link: authUrl,
                existingEmails: new Set(accounts.map(({ email }) => email)),
              });
              void refresh();
            }}
          />
        </div>
      )}
    </div>
  );
}
