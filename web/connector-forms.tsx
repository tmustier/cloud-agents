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

const MAY: ReadonlyArray<{ access: Access; label: string; about: string }> = [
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
            {one.label}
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
  onClose: () => void;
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
        <button type="button" className="plain" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** What to call another account at a service that has one already. */
export function AccountForm({
  title,
  add,
  onClose,
}: {
  title: string;
  add: (account: string) => Promise<void>;
  onClose: () => void;
}) {
  const [account, setAccount] = useState("");
  return (
    <Form
      label="Continue"
      isReady={account.trim() !== ""}
      submit={() => add(account.trim())}
      onClose={onClose}
    >
      <label>
        <span>What to call the other {title} account, so that agents can tell them apart</span>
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
        {needed.name} lets agents in only through an app of your own. You make it once for each{" "}
        {needed.name} account, on one page, and all its services share it.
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
  onClose,
}: {
  taken: ReadonlySet<string>;
  add: (server: NewServer) => Promise<void>;
  onClose: () => void;
}) {
  const [id, setId] = useState("");
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [auth, setAuth] = useState<"oauth" | "bearer">("oauth");
  const [access, setAccess] = useState<Access>("write");
  const why = !ADDED_NAME.test(id)
    ? "Name it with lower-case letters, digits and hyphens, a letter first."
    : taken.has(id)
      ? "There is a connection of that name."
      : undefined;
  return (
    <Form
      label="Add"
      isReady={why === undefined && /^https:\/\/\S+\.\S+/.test(url.trim())}
      submit={() => add({ id, url: url.trim(), description, auth, access })}
      onClose={onClose}
    >
      <label>
        <span>Name, which begins its tools’ names</span>
        <Input
          {...PLAIN}
          placeholder="intranet"
          value={id}
          onChange={(event) => setId(event.target.value.trim().toLowerCase())}
          autoFocus
        />
      </label>
      <label>
        <span>Address of the MCP server</span>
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
        <span>What it is for, as agents read it when they look for tools</span>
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
