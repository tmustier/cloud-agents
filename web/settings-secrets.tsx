import { Button } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { SecretUse } from "../src/secrets.ts";
import { addressLine, billedTo } from "../src/addresses.ts";
import type { SavedAddress } from "../src/addresses.ts";
import { changedSecret, saveSecret } from "./answers.ts";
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
  const { value: secrets } = read;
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
                {(close) => <Secret secret={secret} addresses={addresses} onSaved={close} />}
              </Item>
            ))}
        </Group>
      ))}
      {secrets !== undefined && (
        <Group label="New secret">
          <Item name="Add secret" isAdd>
            {(close) => <SecretForm save={saveSecret} onSaved={close} />}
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
  onSaved,
}: {
  secret: SecretRow;
  addresses: ReadonlyArray<SavedAddress> | undefined;
  onSaved: () => void;
}) {
  const { name, use } = secret;
  const repos = secret.repos ?? null;
  const [isReplacing, setReplacing] = useState(false);
  const change = (of: Parameters<typeof api.setSecret>[2]) => saveSecret(name, repos, of);
  const remove = (
    <Act
      label="Remove"
      isRisky
      run={async () => {
        await api.removeSecret(name, repos);
        changedSecret(name, repos);
      }}
    />
  );
  const isCard = use.kind === "typed" && use.form === "card";
  return (
    <>
      <p className="quiet">{aboutOf(use)}</p>
      <ForAgentsIn repos={repos} save={(moveTo) => change({ moveTo })} />
      {use.kind === "typed" && (
        <TypedSettings use={use} addresses={addresses} save={(next) => change({ use: next })} />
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
  const apply = () => void action.run(() => save(chosen));
  return (
    <div className="fields">
      <div className="starts-in">
        <span>For agents in{action.pending && <span role="status"> · Saving…</span>}</span>
        <div inert={action.pending}>
          <RepositoriesPicker
            value={chosen}
            onChange={setChosen}
            onClose={() => {
              if (chosen?.length === 0) {
                setChosen(repos);
              } else if (isChanged) {
                apply();
              }
            }}
          />
        </div>
      </div>
      {isChanged && <Notice problem={action.problem} retry={apply} />}
    </div>
  );
}

function TypedSettings({
  use,
  addresses,
  save,
}: {
  use: TypedUse;
  addresses: ReadonlyArray<SavedAddress> | undefined;
  save: (use: TypedUse) => Promise<void>;
}) {
  const action = useAction();
  const [field, setField] = useState<"approval" | "billing">();
  const billed =
    use.form === "card" && addresses !== undefined ? billedTo(use.billing, addresses) : undefined;
  return (
    <>
      <AskSwitch
        isOn={use.approve === true}
        disabled={action.pending}
        isPending={action.pending && field === "approval"}
        onChange={(approve) =>
          void action.run(() => {
            setField("approval");
            return save({ ...use, approve });
          })
        }
      />
      {use.form === "card" &&
        addresses !== undefined &&
        (billed === undefined ? (
          <p className="quiet">No billing address: add one under Your details.</p>
        ) : addresses.length === 1 ? (
          <p className="quiet">Billing address: {billed.name}.</p>
        ) : (
          <div className="fields">
            <label>
              <span>
                Billing address
                {action.pending && field === "billing" && <span role="status"> · Saving…</span>}
              </span>
              <select
                value={billed.id}
                disabled={action.pending}
                onChange={(event) => {
                  const billing = event.target.value;
                  void action.run(() => {
                    setField("billing");
                    return save({ ...use, billing });
                  });
                }}
              >
                {addresses.map(({ id, name, address }) => (
                  <option key={id} value={id}>
                    {name}: {addressLine(address)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ))}
      <Notice problem={action.problem} />
    </>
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
