import { Button, Input, SegmentedControl } from "@earendil-works/elanor-react";
import { useEffect, useId, useState } from "react";
import type { SecretUse } from "../src/secrets.ts";
import { api } from "./api.ts";
import type { SecretRow } from "./api.ts";
import { useAction, useRead } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Act, Item, Part, ValueForm } from "./settings-part.tsx";

const EVERY_AGENT = "Every agent";
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const keyOf = ({ name, repo }: Pick<SecretRow, "name" | "repo">): string => `${repo ?? ""} ${name}`;

const sentence = (text: string): string => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;

/** Secrets by the agents that get them: every agent's first, then each repository's. */
export function Secrets() {
  const { value: secrets, problem, refresh } = useRead(api.allSecrets);
  const [open, setOpen] = useState<string>();
  const places = [...new Set((secrets ?? []).map(({ repo }) => repo))].toSorted(
    (a, b) => Number(a !== undefined) - Number(b !== undefined) || (a ?? "").localeCompare(b ?? ""),
  );
  return (
    <Part
      title="Secrets"
      about="For the services an agent’s work needs. One for a repository reaches the agents that start in it, and replaces one of the same name for every agent."
    >
      <Notice problem={problem} />
      {secrets === undefined && problem === undefined && <p className="quiet">Loading…</p>}
      {secrets?.length === 0 && <p className="quiet">No secrets yet.</p>}
      {places.map((place) => (
        <div key={place ?? ""} className="group">
          <h3>{place ?? EVERY_AGENT}</h3>
          {secrets
            ?.filter(({ repo }) => repo === place)
            .map((secret) => (
              <Item
                key={secret.name}
                name={secret.name}
                state={`${sentence(secret.how)}.`}
                acts={
                  <>
                    <button
                      type="button"
                      className="plain"
                      onClick={() => setOpen(open === keyOf(secret) ? undefined : keyOf(secret))}
                    >
                      Replace the value
                    </button>
                    <Act
                      label="Remove"
                      isRisky
                      run={async () => {
                        await api.removeSecret(secret.name, secret.repo);
                        await refresh();
                      }}
                    />
                  </>
                }
              >
                {open === keyOf(secret) && (
                  <ValueForm
                    label={`New value of ${secret.name}`}
                    save={async (value) => {
                      await api.setSecret(secret.name, secret.repo, { value });
                      await refresh();
                    }}
                    onClose={() => setOpen(undefined)}
                  />
                )}
              </Item>
            ))}
        </div>
      ))}
      {secrets !== undefined &&
        (open === "" ? (
          <NewSecret onSaved={refresh} onClose={() => setOpen(undefined)} />
        ) : (
          <button type="button" className="plain add" onClick={() => setOpen("")}>
            Add a secret
          </button>
        ))}
    </Part>
  );
}

type Kind = SecretUse["kind"];

function NewSecret({ onSaved, onClose }: { onSaved: () => Promise<void>; onClose: () => void }) {
  const action = useAction();
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [repo, setRepo] = useState("");
  const [kind, setKind] = useState<Kind>("proxy");
  const [hosts, setHosts] = useState("");
  const [header, setHeader] = useState("");
  const [repositories, setRepositories] = useState<Array<string>>([]);
  const listId = useId();
  useEffect(() => {
    api.repositories().then(
      (found) => setRepositories(found.map((one) => one.repo)),
      () => setRepositories([]),
    );
  }, []);
  const named = hosts.split(/[\s,]+/).filter((host) => host !== "");
  const isReady =
    NAME.test(name) && value !== "" && (kind === "env" || named.length > 0) && !action.pending;
  const use: SecretUse =
    kind === "env"
      ? { kind }
      : header.trim() === ""
        ? { kind, hosts: named, header: "Authorization: Bearer {secret}" }
        : { kind, hosts: named, header: header.trim() };
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        void action
          .run(async () => {
            await api.setSecret(name, repo.trim() === "" ? undefined : repo.trim(), { value, use });
            await onSaved();
          })
          .then((saved) => saved && onClose());
      }}
    >
      <label>
        <span>Name, like an environment variable</span>
        <Input
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          placeholder="STRIPE_KEY"
          value={name}
          onChange={(event) => setName(event.target.value.trim())}
          autoFocus
        />
      </label>
      <label>
        <span>Value</span>
        <Input
          type="password"
          autoComplete="off"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
      <label>
        <span>Repository, or empty for every agent</span>
        <Input
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="owner/name"
          list={listId}
          value={repo}
          onChange={(event) => setRepo(event.target.value)}
        />
        <datalist id={listId}>
          {repositories.map((one) => (
            <option key={one} value={one} />
          ))}
        </datalist>
      </label>
      <SegmentedControl.Root
        aria-label="How agents get it"
        value={[kind]}
        onValueChange={([next]) => {
          if (next !== undefined) {
            setKind(next === "env" ? "env" : "proxy");
          }
        }}
      >
        <SegmentedControl.Item value="proxy">Added to requests</SegmentedControl.Item>
        <SegmentedControl.Item value="env">In the environment</SegmentedControl.Item>
      </SegmentedControl.Root>
      {kind === "proxy" ? (
        <>
          <p className="quiet">
            Agents can use it but not read it: it is added outside their machines to HTTPS requests
            to the hosts you name. Name only hosts you trust with the value.
          </p>
          <label>
            <span>Hosts, with a path if only requests under it get it</span>
            <Input
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="api.stripe.com, *.example.com/v1"
              value={hosts}
              onChange={(event) => setHosts(event.target.value)}
            />
          </label>
          <label>
            <span>Header, if not Authorization: Bearer</span>
            <Input
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="DD-API-KEY"
              value={header}
              onChange={(event) => setHeader(event.target.value)}
            />
          </label>
        </>
      ) : (
        <p className="quiet">
          Agents and everything they run can read this value, print it and send it anywhere. Use it
          only for tools that must hold the value themselves.
        </p>
      )}
      {name !== "" && !NAME.test(name) && (
        <p className="quiet">Name it with letters, digits and _, not starting with a digit.</p>
      )}
      <Notice problem={action.problem} />
      <div className="acts">
        <Button type="submit" density="compact" disabled={!isReady}>
          Save
        </Button>
        <button type="button" className="plain" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
