import { Button, ButtonLink, Input } from "@earendil-works/elanor-react";
import { useCallback, useState } from "react";
import { api } from "./api.ts";
import { useAction, useRead } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Act, dayOf, Item, Part, ValueForm } from "./settings-part.tsx";

const GITHUB = "github";
/** What `gh auth token` has, and `admin:repo_hook` for the webhook a watch of a repository adds. */
const NEW_GITHUB_TOKEN =
  "https://github.com/settings/tokens/new?description=cloud-agents&scopes=repo,workflow,read:org,admin:repo_hook";
const NAME = /^[\w.-]{1,100}$/;

/** Keys kept by name that are no model's and no connector's: GitHub's first, then any other. */
export function Keys() {
  const read = useCallback(async () => {
    const [stored, signIns] = await Promise.all([api.credentials(), api.signIns()]);
    const models = new Set(signIns.map(({ provider }) => provider));
    return {
      models,
      keys: stored.filter(
        ({ provider }) => !models.has(provider) && !provider.startsWith("connector:"),
      ),
    };
  }, []);
  const { value, problem, refresh } = useRead(read);
  const keys = value?.keys;
  const [open, setOpen] = useState<string>();
  const github = keys?.find(({ provider }) => provider === GITHUB);
  const others = keys?.filter(({ provider }) => provider !== GITHUB) ?? [];
  const replace = (name: string, label: string) => (
    <ValueForm
      label={label}
      save={async (key) => {
        await api.setKey(name, key);
        await refresh();
      }}
      onClose={() => setOpen(undefined)}
    />
  );
  return (
    <Part
      title="GitHub and other keys"
      about="Agents never see these. GitHub’s is added to their requests to GitHub, outside their machines."
    >
      <Notice problem={problem} />
      {keys === undefined && problem === undefined && <p className="quiet">Loading…</p>}
      {keys !== undefined && (
        <Item
          name="GitHub"
          state={github === undefined ? "No token" : `Token set on ${dayOf(github.updatedAt)}`}
          acts={
            <>
              <button
                type="button"
                className="plain"
                onClick={() => setOpen(open === GITHUB ? undefined : GITHUB)}
              >
                {github === undefined ? "Set a token" : "Replace"}
              </button>
              {github !== undefined && (
                <Act
                  label="Remove"
                  isRisky
                  run={async () => {
                    await api.removeCredential(GITHUB);
                    await refresh();
                  }}
                />
              )}
            </>
          }
        >
          {open === GITHUB && (
            <>
              <ButtonLink
                href={NEW_GITHUB_TOKEN}
                target="_blank"
                rel="noreferrer"
                hierarchy="secondary"
              >
                Make a token on GitHub
              </ButtonLink>
              {replace(GITHUB, "GitHub token")}
            </>
          )}
        </Item>
      )}
      {others.map((key) => (
        <Item
          key={key.provider}
          name={key.provider}
          state={`Set on ${dayOf(key.updatedAt)}`}
          acts={
            <>
              <button
                type="button"
                className="plain"
                onClick={() => setOpen(open === key.provider ? undefined : key.provider)}
              >
                Replace
              </button>
              <Act
                label="Remove"
                isRisky
                run={async () => {
                  await api.removeCredential(key.provider);
                  await refresh();
                }}
              />
            </>
          }
        >
          {open === key.provider && replace(key.provider, `New value of ${key.provider}`)}
        </Item>
      ))}
      {keys !== undefined &&
        (open === "" ? (
          <NewKey
            taken={
              new Set([...(value?.models ?? []), GITHUB, ...keys.map(({ provider }) => provider)])
            }
            onSaved={refresh}
            onClose={() => setOpen(undefined)}
          />
        ) : (
          <button type="button" className="plain add" onClick={() => setOpen("")}>
            Add a key
          </button>
        ))}
    </Part>
  );
}

function NewKey({
  taken,
  onSaved,
  onClose,
}: {
  taken: ReadonlySet<string>;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const action = useAction();
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const why = !NAME.test(name.trim())
    ? "Name it with letters, digits, dots and hyphens."
    : taken.has(name.trim())
      ? "That name is already in use. Check Model sign-ins or the keys above."
      : undefined;
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        void action
          .run(async () => {
            await api.setKey(name.trim(), value.trim());
            await onSaved();
          })
          .then((saved) => saved && onClose());
      }}
    >
      <label>
        <span>Name, such as slack-bot or cloudflare-observability</span>
        <Input
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={name}
          onChange={(event) => setName(event.target.value)}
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
      {name !== "" && why !== undefined && <p className="quiet">{why}</p>}
      <Notice problem={action.problem} />
      <div className="does">
        <Button
          type="submit"

          disabled={action.pending || why !== undefined || value.trim() === ""}
        >
          Save
        </Button>
        <button type="button" className="plain" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
