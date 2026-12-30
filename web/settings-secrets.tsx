import { Button, Input, Switch } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { SecretUse } from "../src/secrets.ts";
import { addressLine, billedTo } from "../src/addresses.ts";
import type { SavedAddress } from "../src/addresses.ts";
import { api } from "./api.ts";
import type { SecretRow } from "./api.ts";
import { useAction } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { EVERY_REPOSITORY, RepositoriesPicker } from "./repository-picker.tsx";
import { Act, Group, Item, SaveForm, Unread, ValueForm } from "./settings-part.tsx";
import type { Read } from "./settings-part.tsx";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BEARER = "Authorization: Bearer {secret}";

type TypedUse = Extract<SecretUse, { kind: "typed" }>;
type CardUse = Extract<SecretUse, { form: "card" }>;

/** The ways an agent can use a secret, as the form for a new one offers them. */
const KINDS = {
  request: {
    label: "API key",
    example: "STRIPE_KEY",
    about: "Added to requests to the hosts you name. Agents can’t read it.",
  },
  env: {
    label: "Environment variable",
    example: "SIGNING_KEY",
    about: "Agents can read it, print it and send it anywhere.",
  },
  card: {
    label: "Payment card",
    example: "CARD",
    about: "Typed into payment forms. Agents can’t read it.",
  },
  text: {
    label: "Text for web forms",
    example: "PASSPORT_NUMBER",
    about: "Typed into web forms. Agents can’t read it.",
  },
} as const;
type Kind = keyof typeof KINDS;

const isKind = (kind: string): kind is Kind => Object.hasOwn(KINDS, kind);

function gistOf(use: SecretUse): string {
  switch (use.kind) {
    case "proxy":
      return use.hosts.join(", ");
    case "env":
      return KINDS.env.label;
    case "typed":
      return use.form === "card" ? use.card : KINDS.text.label;
  }
}

function aboutOf(use: SecretUse): string {
  if (use.kind !== "proxy") {
    return KINDS[use.kind === "env" ? "env" : use.form].about;
  }
  const how =
    "basicUser" in use
      ? ` with Basic authentication as ${use.basicUser}`
      : use.header === BEARER
        ? ""
        : ` as “${use.header}”`;
  return `Added to requests${how}. Agents can’t read it.`;
}

const placeOf = ({ repos }: SecretRow): string => repos?.join(", ") ?? EVERY_REPOSITORY;

/** Secrets by the agents that get them: every agent's first, then those of one repository or of several. */
export function Secrets({
  secrets: read,
  addresses,
}: {
  secrets: Read<Array<SecretRow>>;
  addresses: ReadonlyArray<SavedAddress> | undefined;
}) {
  const { value: secrets, refresh } = read;
  const places = [...new Set((secrets ?? []).map(placeOf))].toSorted(
    (a, b) => Number(b === EVERY_REPOSITORY) - Number(a === EVERY_REPOSITORY) || a.localeCompare(b),
  );
  return (
    <>
      <Unread of={read} />
      {places.map((place) => (
        <Group key={place} title={place}>
          {secrets
            ?.filter((secret) => placeOf(secret) === place)
            .map((secret) => (
              <Item
                key={secret.name}
                name={secret.name}
                detail={gistOf(secret.use)}
                value={
                  secret.use.kind === "typed" && secret.use.approve === true
                    ? "Asks first"
                    : undefined
                }
              >
                {(close) => (
                  <Secret secret={secret} addresses={addresses} refresh={refresh} onSaved={close} />
                )}
              </Item>
            ))}
        </Group>
      ))}
      {secrets !== undefined && (
        <Group label="New secret">
          <Item name="Add secret" isAdd>
            {(close) => <NewSecret refresh={refresh} onSaved={close} />}
          </Item>
        </Group>
      )}
    </>
  );
}

/** What can be changed about one secret. */
function Secret({
  secret,
  addresses,
  refresh,
  onSaved,
}: {
  secret: SecretRow;
  addresses: ReadonlyArray<SavedAddress> | undefined;
  refresh: () => Promise<void>;
  onSaved: () => void;
}) {
  const { name, use } = secret;
  const repos = secret.repos ?? null;
  const [isReplacing, setReplacing] = useState(false);
  const change = async (of: Parameters<typeof api.setSecret>[2]) => {
    await api.setSecret(name, repos, of);
    await refresh();
  };
  const remove = (
    <Act
      label="Remove"
      isRisky
      run={async () => {
        await api.removeSecret(name, repos);
        await refresh();
      }}
    />
  );
  const isCard = use.kind === "typed" && use.form === "card";
  return (
    <>
      <p className="quiet">{aboutOf(use)}</p>
      <ForAgentsIn repos={repos} save={(moveTo) => change({ moveTo })} />
      {use.kind === "typed" && <AskFirst use={use} save={(asks) => change({ use: asks })} />}
      {isCard && addresses !== undefined && (
        <BilledTo use={use} addresses={addresses} save={(billed) => change({ use: billed })} />
      )}
      {isCard && !isReplacing ? (
        <div className="does">
          <Button hierarchy="secondary" onClick={() => setReplacing(true)}>
            Replace card
          </Button>
          {remove}
        </div>
      ) : isCard ? (
        <NewCard save={(value) => change({ value })} onSaved={onSaved} beside={remove} />
      ) : (
        <ValueForm
          label="New value"
          save={(value) => change({ value })}
          onSaved={onSaved}
          beside={remove}
        />
      )}
    </>
  );
}

/** Which repositories' agents get a secret, changed when the picker closes. */
function ForAgentsIn({
  repos,
  save,
}: {
  repos: ReadonlyArray<string> | null;
  save: (repos: ReadonlyArray<string> | null) => Promise<void>;
}) {
  const action = useAction();
  const [chosen, setChosen] = useState(repos);
  const isChanged = chosen?.toSorted().join() !== repos?.toSorted().join();
  return (
    <div className="fields">
      <div className="starts-in">
        <span>For agents in</span>
        <RepositoriesPicker
          value={chosen}
          onChange={setChosen}
          onClose={() => {
            if (chosen?.length === 0) {
              setChosen(repos);
            } else if (isChanged) {
              void action.run(() => save(chosen)).then((isSaved) => isSaved || setChosen(repos));
            }
          }}
        />
      </div>
      <Notice problem={action.problem} />
    </div>
  );
}

/** Whether agents ask before they type a secret into a page, changed at once. */
function AskFirst({ use, save }: { use: TypedUse; save: (use: TypedUse) => Promise<void> }) {
  const action = useAction();
  return (
    <>
      <AskSwitch
        isOn={use.approve === true}
        isPending={action.pending}
        onChange={(approve) => void action.run(() => save({ ...use, approve }))}
      />
      <Notice problem={action.problem} />
    </>
  );
}

function AskSwitch({
  isOn,
  isPending = false,
  onChange,
}: {
  isOn: boolean;
  isPending?: boolean;
  onChange: (isOn: boolean) => void;
}) {
  return (
    <label className="switch">
      <span>Ask me each time</span>
      <Switch.Root checked={isOn} disabled={isPending} onCheckedChange={(next) => onChange(next)}>
        <Switch.Thumb />
      </Switch.Root>
    </label>
  );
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
        <span>Expiry</span>
        <Input
          autoComplete="cc-exp"
          inputMode="numeric"
          placeholder="MM/YY"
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
    return <p className="quiet">No billing address: add one under Your details.</p>;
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
  onSaved,
  beside,
}: {
  save: (value: string) => Promise<void>;
  onSaved: () => void;
  beside: ReactNode;
}) {
  const [card, setCard] = useState(NO_CARD);
  return (
    <SaveForm
      isReady={isEntered(card)}
      save={() => save(JSON.stringify(card))}
      onSaved={onSaved}
      beside={beside}
    >
      <CardFields card={card} onChange={setCard} />
    </SaveForm>
  );
}

function NewSecret({ refresh, onSaved }: { refresh: () => Promise<void>; onSaved: () => void }) {
  const [kind, setKind] = useState<Kind>("request");
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [card, setCard] = useState(NO_CARD);
  const [approve, setApprove] = useState(false);
  const [hosts, setHosts] = useState("");
  const [header, setHeader] = useState("");
  const [repos, setRepos] = useState<Array<string> | null>(null);
  const named = hosts.split(/[\s,]+/).filter((host) => host !== "");
  const asks = approve ? { approve } : {};
  const chosenUse = (): SecretUse => {
    switch (kind) {
      case "request":
        return {
          kind: "proxy",
          hosts: named,
          header: header.trim() === "" ? BEARER : header.trim(),
        };
      case "env":
        return { kind: "env" };
      case "card":
        return { kind: "typed", form: "card", card: "", ...asks };
      case "text":
        return { kind: "typed", form: "text", ...asks };
    }
  };
  return (
    <SaveForm
      isReady={
        NAME.test(name) &&
        (kind === "card" ? isEntered(card) : value !== "") &&
        (kind !== "request" || named.length > 0) &&
        repos?.length !== 0
      }
      save={async () => {
        await api.setSecret(name, repos, {
          createOnly: true,
          value: kind === "card" ? JSON.stringify(card) : value,
          use: chosenUse(),
        });
        await refresh();
      }}
      onSaved={onSaved}
    >
      <label>
        <span>Type</span>
        <select
          value={kind}
          onChange={({ target }) => {
            if (isKind(target.value)) {
              setKind(target.value);
            }
          }}
        >
          {Object.entries(KINDS).map(([one, { label }]) => (
            <option key={one} value={one}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <p className="quiet">{KINDS[kind].about}</p>
      <label>
        <span>Name</span>
        <Input
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          placeholder={KINDS[kind].example}
          value={name}
          onChange={(event) => setName(event.target.value.trim())}
        />
      </label>
      {name !== "" && !NAME.test(name) && (
        <p className="quiet">Use letters, digits and _, not starting with a digit.</p>
      )}
      {kind === "card" ? (
        <CardFields card={card} onChange={setCard} />
      ) : (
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
      {kind === "request" && (
        <>
          <label>
            <span>Hosts</span>
            <Input
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="api.stripe.com, example.com/v1"
              value={hosts}
              onChange={(event) => setHosts(event.target.value)}
            />
          </label>
          <label>
            <span>Header</span>
            <Input
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder={BEARER}
              value={header}
              onChange={(event) => setHeader(event.target.value)}
            />
          </label>
        </>
      )}
      <div className="starts-in">
        <span>For agents in</span>
        <RepositoriesPicker value={repos} onChange={setRepos} />
      </div>
      {(kind === "card" || kind === "text") && <AskSwitch isOn={approve} onChange={setApprove} />}
    </SaveForm>
  );
}
