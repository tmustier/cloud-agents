import { Button, ButtonLink, Input, SegmentedControl } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { ConnectorStatusRow, NeededApp, OwnApp } from "../src/connector-policy.ts";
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
  {
    access: "open",
    about:
      "Agents can make changes without asking. Sending email through Gmail or Superhuman still needs your approval.",
  },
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
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  const [isCopied, setCopied] = useState(false);
  const other = useAction();
  return (
    <Form
      label={`Sign in to ${needed.name}`}
      isReady={id.trim() !== "" && secret.trim() !== ""}
      submit={() => give({ id: id.trim(), secret: secret.trim() })}
      onClose={onClose}
    >
      <p>
        {needed.name} needs an app of your own, made once for each {needed.name} account.
      </p>
      <ol className="how-to">
        <li>
          Copy this address.
          <code>{needed.redirectUri}</code>
          <button
            type="button"
            className="plain"
            onClick={() =>
              void navigator.clipboard.writeText(needed.redirectUri).then(() => setCopied(true))
            }
          >
            {isCopied ? "Copied" : "Copy"}
          </button>
        </li>
        <li>
          Open {needed.name}’s page and sign in with that account. Press “Add URI” under “Authorized
          redirect URIs”, paste the address, agree to the policy and press “Continue”.
          <ButtonLink hierarchy="secondary" href={needed.setup} target="_blank" rel="noreferrer">
            Open {needed.name}’s page
          </ButtonLink>
        </li>
        <li>Paste the client ID and secret it shows.</li>
      </ol>
      <label>
        <span>Client ID</span>
        <Input {...PLAIN} value={id} onChange={(event) => setId(event.target.value)} />
      </label>
      <label>
        <span>Client secret</span>
        <Input
          {...PLAIN}
          type="password"
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
        />
      </label>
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
