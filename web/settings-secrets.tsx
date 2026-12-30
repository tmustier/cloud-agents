import { Button } from "@earendil-works/elanor-react";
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
import { AskSwitch, CardFields, isEntered, KINDS, NO_CARD } from "./secret-fields.tsx";
import { BEARER, SecretForm } from "./secret-form.tsx";
import { Act, Group, Item, SaveForm, ValueForm } from "./settings-part.tsx";
import type { Answered } from "./question.ts";

type TypedUse = Extract<SecretUse, { kind: "typed" }>;
type CardUse = Extract<SecretUse, { form: "card" }>;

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
  secrets: Answered<Array<SecretRow>>;
  addresses: ReadonlyArray<SavedAddress> | undefined;
}) {
  const { value: secrets, refresh } = read;
  const places = [...new Set((secrets ?? []).map(placeOf))].toSorted(
    (a, b) => Number(b === EVERY_REPOSITORY) - Number(a === EVERY_REPOSITORY) || a.localeCompare(b),
  );
  return (
    <>
      <Notice problem={read.problem} />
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
            {(close) => (
              <SecretForm
                save={async (name, repos, of) => {
                  await api.setSecret(name, repos, of);
                  await refresh();
                }}
                onSaved={close}
              />
            )}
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
