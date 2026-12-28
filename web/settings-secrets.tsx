import { Button, Input, SegmentedControl } from "@earendil-works/elanor-react";
import { useEffect, useId, useState } from "react";
import type { SecretUse } from "../src/secrets.ts";
import { addressLine, billedTo } from "../src/addresses.ts";
import type { SavedAddress } from "../src/addresses.ts";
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
export function Secrets({ addresses }: { addresses: ReadonlyArray<SavedAddress> | undefined }) {
  const { value: secrets, problem, refresh } = useRead(api.allSecrets);
  const [open, setOpen] = useState<string>();
  const places = [...new Set((secrets ?? []).map(({ repo }) => repo ?? ""))].toSorted((a, b) =>
    a.localeCompare(b),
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
        <div key={place} className="place">
          <h3>{place === "" ? EVERY_AGENT : place}</h3>
          {secrets
            ?.filter(({ repo }) => (repo ?? "") === place)
            .map((secret) => {
              const typedUse = isTypedUse(secret.use) ? secret.use : undefined;
              return (
                <Item
                  key={secret.name}
                  name={secret.name}
                  state={`${sentence(secret.how)}.`}
                  acts={
                    <>
                      {typedUse !== undefined && (
                        <Act
                          label={typedUse.approve ? "Don’t ask first" : "Ask first"}
                          run={async () => {
                            await api.setSecret(secret.name, secret.repo, {
                              use: { ...typedUse, approve: !typedUse.approve },
                            });
                            await refresh();
                          }}
                        />
                      )}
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
                  {isCardUse(secret.use) && addresses !== undefined && (
                    <BilledTo
                      use={secret.use}
                      addresses={addresses}
                      save={async (use) => {
                        await api.setSecret(secret.name, secret.repo, { use });
                        await refresh();
                      }}
                    />
                  )}
                  {open === keyOf(secret) &&
                    (isCardUse(secret.use) ? (
                      <NewCard
                        save={async (value) => {
                          await api.setSecret(secret.name, secret.repo, { value });
                          await refresh();
                        }}
                        onClose={() => setOpen(undefined)}
                      />
                    ) : (
                      <ValueForm
                        label={`New value of ${secret.name}`}
                        save={async (value) => {
                          await api.setSecret(secret.name, secret.repo, { value });
                          await refresh();
                        }}
                        onClose={() => setOpen(undefined)}
                      />
                    ))}
                </Item>
              );
            })}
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
type Form = Extract<SecretUse, { kind: "typed" }>["form"];

const KINDS: ReadonlyArray<Kind> = ["proxy", "env", "typed"];

type TypedUse = Extract<SecretUse, { kind: "typed" }>;
type CardUse = Extract<SecretUse, { form: "card" }>;

function isTypedUse(use: SecretUse): use is TypedUse {
  return use.kind === "typed";
}

function isCardUse(use: SecretUse): use is CardUse {
  return use.kind === "typed" && use.form === "card";
}

type CardEntry = { number: string; expiry: string; code: string; name: string };

const NO_CARD: CardEntry = { number: "", expiry: "", code: "", name: "" };

const isEntered = (card: CardEntry): boolean =>
  Object.values(card).every((part) => part.trim() !== "");

/** The browser offers a card it has saved, as these are named like a payment form's. */
function CardFields({ card, onChange }: { card: CardEntry; onChange: (card: CardEntry) => void }) {
  return (
    <>
      <label>
        <span>Card number</span>
        <Input
          autoComplete="cc-number"
          inputMode="numeric"
          value={card.number}
          onChange={(event) => onChange({ ...card, number: event.target.value })}
        />
      </label>
      <label>
        <span>Expiry, as MM/YY</span>
        <Input
          autoComplete="cc-exp"
          inputMode="numeric"
          placeholder="03/30"
          value={card.expiry}
          onChange={(event) => onChange({ ...card, expiry: event.target.value })}
        />
      </label>
      <label>
        <span>Security code</span>
        <Input
          type="password"
          autoComplete="cc-csc"
          inputMode="numeric"
          value={card.code}
          onChange={(event) => onChange({ ...card, code: event.target.value })}
        />
      </label>
      <label>
        <span>Name on the card</span>
        <Input
          autoComplete="cc-name"
          autoCapitalize="words"
          spellCheck={false}
          value={card.name}
          onChange={(event) => onChange({ ...card, name: event.target.value })}
        />
      </label>
    </>
  );
}

/** Which of the owner's addresses a card is billed to. */
function BilledTo({
  use,
  addresses,
  save,
}: {
  use: CardUse;
  addresses: ReadonlyArray<SavedAddress>;
  save: (use: CardUse) => Promise<void>;
}) {
  const action = useAction();
  const billed = billedTo(use.billing, addresses);
  if (billed === undefined) {
    return <p className="quiet">For its billing address, add an address under Your details.</p>;
  }
  if (addresses.length === 1) {
    return <p className="quiet">Billing address: {billed.name}.</p>;
  }
  return (
    <div className="fields">
      <label>
        <span>Billing address</span>
        <select
          value={billed.id}
          disabled={action.pending}
          onChange={(event) => {
            const billing = event.target.value;
            void action.run(() => save({ ...use, billing }));
          }}
        >
          {addresses.map(({ id, name, address }) => (
            <option key={id} value={id}>
              {name}: {addressLine(address)}
            </option>
          ))}
        </select>
      </label>
      <Notice problem={action.problem} />
    </div>
  );
}

function NewCard({
  save,
  onClose,
}: {
  save: (value: string) => Promise<void>;
  onClose: () => void;
}) {
  const action = useAction();
  const [card, setCard] = useState(NO_CARD);
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        void action.run(() => save(JSON.stringify(card))).then((saved) => saved && onClose());
      }}
    >
      <CardFields card={card} onChange={setCard} />
      <Notice problem={action.problem} />
      <div className="does">
        <Button type="submit" disabled={action.pending || !isEntered(card)}>
          Save
        </Button>
        <button type="button" className="plain" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function NewSecret({ onSaved, onClose }: { onSaved: () => Promise<void>; onClose: () => void }) {
  const action = useAction();
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [repo, setRepo] = useState("");
  const [kind, setKind] = useState<Kind>("proxy");
  const [form, setForm] = useState<Form>("card");
  const [approve, setApprove] = useState(false);
  const [card, setCard] = useState(NO_CARD);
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
  const isCard = kind === "typed" && form === "card";
  const isReady =
    NAME.test(name) &&
    (isCard ? isEntered(card) : value !== "") &&
    (kind !== "proxy" || named.length > 0) &&
    !action.pending;
  const use: SecretUse =
    kind === "env"
      ? { kind }
      : kind === "typed"
        ? form === "card"
          ? { kind, form, card: "", ...(approve && { approve: true }) }
          : { kind, form, ...(approve && { approve: true }) }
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
            await api.setSecret(name, repo.trim() === "" ? undefined : repo.trim(), {
              createOnly: true,
              value: isCard ? JSON.stringify(card) : value,
              use,
            });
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
      {!isCard && (
        <label>
          <span>Value</span>
          <Input
            type="password"
            autoComplete="off"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
      )}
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
          setKind(KINDS.find((one) => one === next) ?? kind);
        }}
      >
        <SegmentedControl.Item value="proxy">Added to requests</SegmentedControl.Item>
        <SegmentedControl.Item value="env">In the environment</SegmentedControl.Item>
        <SegmentedControl.Item value="typed">Typed into pages</SegmentedControl.Item>
      </SegmentedControl.Root>
      {kind === "typed" ? (
        <>
          <p className="quiet">
            For a payment card, or a detail such as a passport number. Agents can’t read it. When
            typed into a web page, it is shown as dots and kept out of what the agent reads.
          </p>
          <SegmentedControl.Root
            aria-label="What it is"
            value={[form]}
            onValueChange={([next]) => setForm(next === "text" ? "text" : "card")}
          >
            <SegmentedControl.Item value="card">A card</SegmentedControl.Item>
            <SegmentedControl.Item value="text">One line of text</SegmentedControl.Item>
          </SegmentedControl.Root>
          <SegmentedControl.Root
            aria-label="Whether agents ask before typing it"
            value={[approve ? "ask" : "no"]}
            onValueChange={([next]) => setApprove(next === "ask")}
          >
            <SegmentedControl.Item value="no">No asking</SegmentedControl.Item>
            <SegmentedControl.Item value="ask">Ask first</SegmentedControl.Item>
          </SegmentedControl.Root>
          <p className="quiet">
            {approve
              ? "When an agent needs it on a page, it asks you first, saying where and what for."
              : "Agents type it into pages without a separate approval prompt."}
          </p>
          {isCard && <CardFields card={card} onChange={setCard} />}
        </>
      ) : kind === "proxy" ? (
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
      <div className="does">
        <Button type="submit" disabled={!isReady}>
          Save
        </Button>
        <button type="button" className="plain" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
