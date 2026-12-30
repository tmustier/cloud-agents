import { Input } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { SecretUse } from "../src/secrets.ts";
import type { SecretRow } from "./api.ts";
import { RepositoriesPicker } from "./repository-picker.tsx";
import { AskSwitch, CardFields, isEntered, isKind, KINDS, NO_CARD } from "./secret-fields.tsx";
import type { Kind } from "./secret-fields.tsx";
import { dayOf, SaveForm } from "./settings-part.tsx";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const BEARER = "Authorization: Bearer {secret}";

type Repositories = Array<string> | null;

/** What a new secret is to be, for a form that needs only its value. */
type AskedFor = { name: string; use: SecretUse; repos: Repositories };

const kindOf = (use: SecretUse): Kind =>
  use.kind === "proxy" ? "request" : use.kind === "env" ? "env" : use.form;

/** The secret called `name` that an agent for `repos` has now, which a new value replaces where it is. */
const hadBy = (
  secrets: ReadonlyArray<SecretRow>,
  name: string,
  repos: Repositories,
): SecretRow | undefined => {
  const named = secrets.filter((one) => one.name === name);
  return (
    named.find((one) => one.repos?.some((repo) => repos?.includes(repo)) === true) ??
    named.find((one) => one.repos === undefined)
  );
};

/** A new secret. One that is `asked` for begins with its value, and the rest is in a few words until it is to change. */
export function SecretForm({
  asked,
  secrets = [],
  save,
  onSaved,
  beside,
}: {
  asked?: AskedFor;
  /** Those there are, of which one that is asked for again is replaced. */
  secrets?: ReadonlyArray<SecretRow> | undefined;
  save: (
    name: string,
    repos: Repositories,
    of: { value: string; use: SecretUse; createOnly?: true; moveTo?: Repositories },
  ) => Promise<void>;
  onSaved: () => void;
  beside?: ReactNode;
}) {
  const use = asked?.use;
  const proxied = use?.kind === "proxy" ? use : undefined;
  const [isWhole, setWhole] = useState(asked === undefined);
  const [kind, setKind] = useState<Kind>(use === undefined ? "request" : kindOf(use));
  const [name, setName] = useState(asked?.name ?? "");
  const [value, setValue] = useState("");
  const [card, setCard] = useState(NO_CARD);
  const [hosts, setHosts] = useState(proxied?.hosts.join(", ") ?? "");
  const [header, setHeader] = useState(
    proxied !== undefined && "header" in proxied && proxied.header !== BEARER ? proxied.header : "",
  );
  const [basicUser, setBasicUser] = useState(
    proxied !== undefined && "basicUser" in proxied ? proxied.basicUser : undefined,
  );
  const [chosenRepos, setRepos] = useState<Repositories>();
  const [chosenApprove, setApprove] = useState<boolean>();
  const had = asked === undefined ? undefined : hadBy(secrets, name, asked.repos);
  const repos =
    chosenRepos === undefined ? (had ? (had.repos ?? null) : (asked?.repos ?? null)) : chosenRepos;
  /** One for all repositories stays for the others when this is to be for some. */
  const replaced = had?.repos !== undefined || repos === null ? had : undefined;
  const approve =
    chosenApprove ??
    (replaced?.use.kind === "typed" && replaced.use.form === kind
      ? replaced.use.approve === true
      : kind === "card");
  const named = hosts.split(/[\s,]+/).filter((host) => host !== "");
  const isTyped = kind === "card" || kind === "text";
  const chosenUse = (): SecretUse => {
    switch (kind) {
      case "request":
        return {
          kind: "proxy",
          hosts: named,
          ...(basicUser === undefined
            ? { header: header.trim() === "" ? BEARER : header.trim() }
            : { basicUser }),
        };
      case "env":
        return { kind: "env" };
      case "card":
        return { kind: "typed", form: "card", card: "", approve };
      case "text":
        return { kind: "typed", form: "text", approve };
    }
  };
  const valueFields =
    kind === "card" ? (
      <CardFields card={card} onChange={setCard} />
    ) : (
      <label>
        <span>{asked === undefined || !NAME.test(name) ? "Value" : name}</span>
        <Input
          type="password"
          autoComplete="off"
          placeholder={asked === undefined ? undefined : "Paste it here"}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
    );
  const how =
    kind !== "request" ? undefined : basicUser !== undefined ? (
      <>, with the user name {basicUser}</>
    ) : header.trim() === "" ? undefined : (
      <> as “{header.trim()}”</>
    );
  return (
    <SaveForm
      isReady={
        NAME.test(name) &&
        (kind === "card" ? isEntered(card) : value.trim() !== "") &&
        (kind !== "request" || named.length > 0) &&
        repos?.length !== 0
      }
      save={() =>
        save(name, replaced === undefined ? repos : (replaced.repos ?? null), {
          value: kind === "card" ? JSON.stringify(card) : value.trim(),
          use: chosenUse(),
          ...(replaced === undefined
            ? { createOnly: true }
            : chosenRepos !== undefined && { moveTo: chosenRepos }),
        })
      }
      onSaved={onSaved}
      beside={beside}
    >
      {asked !== undefined && valueFields}
      {!isWhole && (
        <p className="quiet">
          {kind === "request" ? (
            <>
              Sent only to <b>{named.join(", ")}</b>
              {how}. Agents can’t read it.
            </>
          ) : (
            KINDS[kind].about
          )}{" "}
          {repos === null ? (
            "For agents in all repositories."
          ) : (
            <>
              For agents in <b>{repos.join(", ")}</b>.
            </>
          )}{" "}
          {replaced !== undefined && <>Replaces the one from {dayOf(replaced.updatedAt)}. </>}
          <button type="button" className="inline" onClick={() => setWhole(true)}>
            Change
          </button>
        </p>
      )}
      {isWhole && (
        <>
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
          {asked === undefined && valueFields}
          {kind === "request" && (
            <>
              <Words
                label="Hosts"
                placeholder="api.stripe.com, example.com/v1"
                value={hosts}
                onChange={setHosts}
              />
              {basicUser === undefined ? (
                <Words label="Header" placeholder={BEARER} value={header} onChange={setHeader} />
              ) : (
                <Words
                  label="User name"
                  placeholder="As in Basic authentication"
                  value={basicUser}
                  onChange={setBasicUser}
                />
              )}
            </>
          )}
          <div className="starts-in">
            <span>For agents in</span>
            <RepositoriesPicker value={repos} onChange={setRepos} />
          </div>
          {asked !== undefined && replaced !== undefined && (
            <p className="quiet">Replaces the one from {dayOf(replaced.updatedAt)}.</p>
          )}
        </>
      )}
      {isTyped && <AskSwitch isOn={approve} onChange={setApprove} />}
    </SaveForm>
  );
}

function Words({
  label,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      <span>{label}</span>
      <Input
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}
