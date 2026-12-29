import { Button, ButtonLink, Input, SegmentedControl } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { ConnectorStatusRow, NeededApp, OwnApp } from "../src/connector-policy.ts";
import type { SenderSetup } from "../src/gmail-sender.ts";
import { useAction } from "./hooks.ts";
import { Notice } from "./notice.tsx";

type Access = ConnectorStatusRow["access"];

const PLAIN = {
  autoComplete: "off",
  autoCapitalize: "off",
  autoCorrect: "off",
  spellCheck: false,
} as const;

export const ACCESS_LABELS: Record<Access, string> = {
  read: "Read only",
  write: "Asks first",
  open: "Full access",
};

const MAY: ReadonlyArray<{ access: Access; about: string }> = [
  { access: "read", about: "Agents can’t change anything." },
  { access: "write", about: "Agents read freely and ask before they change something." },
  { access: "open", about: "Agents read and change without asking." },
];

/** What agents may do with a connection. */
export function AccessPicker({
  value,
  onPick,
}: {
  value: Access;
  onPick: (access: Access) => void;
}) {
  return (
    <>
      <SegmentedControl.Root
        aria-label="What agents may do there"
        value={[value]}
        onValueChange={([next]) => {
          const picked = MAY.find((one) => one.access === next);
          if (picked !== undefined) {
            onPick(picked.access);
          }
        }}
      >
        {MAY.map((one) => (
          <SegmentedControl.Item key={one.access} value={one.access}>
            {ACCESS_LABELS[one.access]}
          </SegmentedControl.Item>
        ))}
      </SegmentedControl.Root>
      <p className="quiet">{MAY.find((one) => one.access === value)?.about}</p>
    </>
  );
}

function Form({
  submit,
  label,
  isReady,
  onClose,
  children,
}: {
  submit: () => Promise<void>;
  label: string;
  isReady: boolean;
  /** For what can't be closed at its row. */
  onClose?: () => void;
  children: ReactNode;
}) {
  const action = useAction();
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(submit);
      }}
    >
      {children}
      <Notice problem={action.problem} />
      <div className="does">
        <Button type="submit" disabled={!isReady || action.pending}>
          {label}
        </Button>
        {onClose !== undefined && (
          <button type="button" className="plain" onClick={onClose}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

/** What to call another account at a service that has one already. */
export function AccountForm({
  title,
  add,
}: {
  title: string;
  add: (account: string) => Promise<void>;
}) {
  const [account, setAccount] = useState("");
  return (
    <Form label="Continue" isReady={account.trim() !== ""} submit={() => add(account.trim())}>
      <label>
        <span>Name for the other {title} account</span>
        <Input
          {...PLAIN}
          placeholder="work"
          maxLength={40}
          value={account}
          onChange={(event) => setAccount(event.target.value)}
          autoFocus
        />
      </label>
    </Form>
  );
}

function CopyAddress({ address }: { address: string }) {
  const [isCopied, setCopied] = useState(false);
  return (
    <li>
      Copy this address.
      <code>{address}</code>
      <button
        type="button"
        className="plain"
        onClick={() => void navigator.clipboard.writeText(address).then(() => setCopied(true))}
      >
        {isCopied ? "Copied" : "Copy"}
      </button>
    </li>
  );
}

function AppFields({ app, onChange }: { app: OwnApp; onChange: (app: OwnApp) => void }) {
  return (
    <>
      <label>
        <span>Client ID</span>
        <Input
          {...PLAIN}
          value={app.id}
          onChange={(event) => onChange({ ...app, id: event.target.value })}
        />
      </label>
      <label>
        <span>Client secret</span>
        <Input
          {...PLAIN}
          type="password"
          value={app.secret}
          onChange={(event) => onChange({ ...app, secret: event.target.value })}
        />
      </label>
    </>
  );
}

const NO_APP: OwnApp = { id: "", secret: "" };
const trimmed = ({ id, secret }: OwnApp): OwnApp => ({ id: id.trim(), secret: secret.trim() });
const isWhole = (app: OwnApp) => Object.values(trimmed(app)).every((part) => part !== "");

/** The steps to the owner's own sign-in to Gmail, which sends what they approve. */
export function SenderForm({
  setup: { redirectUri, setup },
  give,
  onClose,
}: {
  setup: SenderSetup;
  give: (app: OwnApp) => Promise<void>;
  onClose: () => void;
}) {
  const [app, setApp] = useState(NO_APP);
  return (
    <Form
      label="Sign in to Google"
      isReady={isWhole(app)}
      submit={() => give(trimmed(app))}
      onClose={onClose}
    >
      <p>
        Google wants a client of its own for what you send yourself, next to the one your agents
        use.
      </p>
      <ol className="how-to">
        <CopyAddress address={redirectUri} />
        <li>
          Open Google’s page, in the project you made for this Gmail account. Pick “Web
          application”, leave “Use this client for an AI-powered agent” off, add the address under
          “Authorized redirect URIs” and press “Create”.
          <ButtonLink hierarchy="secondary" href={setup} target="_blank" rel="noreferrer">
            Open Google’s page
          </ButtonLink>
        </li>
        <li>Paste the client ID and secret it shows.</li>
      </ol>
      <AppFields app={app} onChange={setApp} />
      <p className="quiet">
        Google asks whether cloud-agents may manage drafts and send emails. It can’t open your other
        mail with that. If Google says it hasn’t verified the app, that is because the app is yours:
        press “Advanced” and go on.
      </p>
    </Form>
  );
}

/** The steps to make an app of your own at a provider, whose id and secret go in here. */
export function OwnAppForm({
  needed,
  give,
  onClose,
}: {
  needed: NeededApp;
  give: (app: OwnApp | "other") => Promise<void>;
  onClose: () => void;
}) {
  const [app, setApp] = useState(NO_APP);
  const other = useAction();
  return (
    <Form
      label={`Sign in to ${needed.name}`}
      isReady={isWhole(app)}
      submit={() => give(trimmed(app))}
      onClose={onClose}
    >
      <p>
        {needed.name} needs an app of your own, made once for each {needed.name} account.
      </p>
      <ol className="how-to">
        <CopyAddress address={needed.redirectUri} />
        <li>
          Open {needed.name}’s page and sign in with that account. Press “Add URI” under “Authorized
          redirect URIs”, paste the address, agree to the policy and press “Continue”.
          <ButtonLink hierarchy="secondary" href={needed.setup} target="_blank" rel="noreferrer">
            Open {needed.name}’s page
          </ButtonLink>
        </li>
        <li>Paste the client ID and secret it shows.</li>
      </ol>
      <AppFields app={app} onChange={setApp} />
      {needed.hasOther && (
        <>
          <button
            type="button"
            className="link"
            disabled={other.pending}
            onClick={() => void other.run(() => give("other"))}
          >
            Use the app of my other account instead
          </button>
          <p className="quiet">That works only if you set it up for more than one account.</p>
          <Notice problem={other.problem} />
        </>
      )}
      <p className="quiet">
        For an account that a company manages, see{" "}
        <a href={needed.guide} target="_blank" rel="noreferrer">
          {needed.name}’s guide
        </a>
        .
      </p>
    </Form>
  );
}

const ADDED_NAME = /^[a-z][a-z0-9-]{1,30}$/;

export type NewServer = {
  id: string;
  url: string;
  description: string;
  auth: "oauth" | "bearer";
  access: Access;
};

/** A server that is not in the directory: where it is, how to sign in to it, and what agents may do there. */
export function ServerForm({
  taken,
  add,
}: {
  taken: ReadonlySet<string>;
  add: (server: NewServer) => Promise<void>;
}) {
  const [id, setId] = useState("");
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [auth, setAuth] = useState<"oauth" | "bearer">("oauth");
  const [access, setAccess] = useState<Access>("write");
  const why = !ADDED_NAME.test(id)
    ? "Use lower-case letters, digits and hyphens, a letter first."
    : taken.has(id)
      ? "There is a connection of that name."
      : undefined;
  return (
    <Form
      label="Add"
      isReady={why === undefined && /^https:\/\/\S+\.\S+/.test(url.trim())}
      submit={() => add({ id, url: url.trim(), description, auth, access })}
    >
      <label>
        <span>Name</span>
        <Input
          {...PLAIN}
          placeholder="intranet"
          value={id}
          onChange={(event) => setId(event.target.value.trim().toLowerCase())}
          autoFocus
        />
      </label>
      <label>
        <span>URL</span>
        <Input
          {...PLAIN}
          type="url"
          inputMode="url"
          placeholder="https://mcp.example.com/mcp"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
      </label>
      <label>
        <span>What agents can use it for</span>
        <Input
          autoComplete="off"
          placeholder="Our handbook and holidays"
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
        <SegmentedControl.Item value="oauth">Sign in</SegmentedControl.Item>
        <SegmentedControl.Item value="bearer">API key</SegmentedControl.Item>
      </SegmentedControl.Root>
      <AccessPicker value={access} onPick={setAccess} />
      {id !== "" && why !== undefined && <p className="quiet">{why}</p>}
    </Form>
  );
}
