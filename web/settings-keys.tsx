import { ButtonLink, Input } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { SignInRow } from "../src/models.ts";
import type { CredentialSummary } from "../src/protocol.ts";
import { answers } from "./answers.ts";
import { api } from "./api.ts";
import { Notice } from "./notice.tsx";
import { Act, dayOf, Group, Item, SaveForm, ValueForm } from "./settings-part.tsx";
import type { Answered } from "./question.ts";

export const GITHUB = "github";
/** What `gh auth token` has, and `admin:repo_hook` for the webhook a watch of a repository adds. */
const NEW_GITHUB_TOKEN =
  "https://github.com/settings/tokens/new?description=cloud-agents&scopes=repo,workflow,read:org,admin:repo_hook";
export const GITHUB_BILLING = "github-billing";
export const NEW_BILLING_TOKEN =
  "https://github.com/settings/personal-access-tokens/new?name=cloud-agents+billing&description=Lets+cloud-agents+show+what+GitHub+charges&expires_in=none&plan=read";
const NAME = /^[\w.-]{1,100}$/;

/** `make` is where the key is made, with all it needs filled in. */
type KnownKey = { label: string; about: string; make?: string };

/** The keys that cloud-agents looks up by name, and what each is for. */
const KNOWN: ReadonlyMap<string, KnownKey> = new Map([
  [
    "e2b",
    {
      label: "E2B API key",
      about: "Runs sandboxes on E2B.",
      make: "https://e2b.dev/dashboard?tab=keys",
    },
  ],
  ["sailbox", { label: "Sailbox API key", about: "Runs sandboxes on Sailbox." }],
  ["slack-bot", { label: "Slack bot token", about: "Lets agents message you in Slack." }],
  [
    "slack-signing-secret",
    { label: "Slack signing secret", about: "Lets your Slack replies reach agents." },
  ],
  [
    "cloudflare-analytics",
    { label: "Cloudflare costs", about: "Shows what Cloudflare costs under Usage." },
  ],
  [
    GITHUB_BILLING,
    {
      label: "GitHub billing",
      about: "Shows what GitHub charges under Usage.",
      make: NEW_BILLING_TOKEN,
    },
  ],
  [
    "cloudflare-observability",
    { label: "Cloudflare errors", about: "Lets agents read why your Workers fail." },
  ],
  [
    "cloudflare-alerts",
    { label: "Cloudflare alerts", about: "Lets Cloudflare wake an agent when a Worker fails." },
  ],
  [
    "cloudflare-deploy",
    { label: "Cloudflare deploys", about: "Lets agents deploy your Workers and test copies." },
  ],
]);

/** Made by the Worker itself, for notifications. */
const OWN = "web-push";

const labelOf = (provider: string): string => KNOWN.get(provider)?.label ?? provider;

/** The stored keys that are no model's, no connection's and not GitHub's. */
export function platformKeys(
  stored: ReadonlyArray<CredentialSummary>,
  signIns: ReadonlyArray<SignInRow>,
): Array<CredentialSummary> {
  const elsewhere = new Set([GITHUB, OWN, ...signIns.map(({ provider }) => provider)]);
  return stored
    .filter(({ provider }) => !elsewhere.has(provider) && !provider.startsWith("connector:"))
    .toSorted((a, b) => labelOf(a.provider).localeCompare(labelOf(b.provider)));
}

function changedKey(provider: string, saved: CredentialSummary | null | undefined): void {
  if (saved !== undefined) {
    answers.credentials.change((all) => {
      const others = all.filter((one) => one.provider !== provider);
      return saved === null ? others : [...others, saved];
    });
  }
  void answers.credentials.refresh();
  if (provider === "e2b" || provider === "sailbox") {
    answers.sandbox.change((settings) => ({
      ...settings,
      [provider === "e2b" ? "hasKey" : "hasSailboxKey"]: saved !== null,
    }));
    void answers.sandbox.refresh();
  }
}

/** Keeps the summary, not the key, everywhere that uses it. */
export async function saveKey(provider: string, key: string): Promise<void> {
  const { credential } = await api.setKey(provider, key);
  changedKey(provider, credential);
}

function RemoveKey({ provider, onRemoved }: { provider: string; onRemoved?: () => void }) {
  return (
    <Act
      label="Remove"
      isRisky
      run={async () => {
        await api.removeCredential(provider);
        changedKey(provider, null);
        onRemoved?.();
      }}
    />
  );
}

/** The token agents reach GitHub with, among the connections. */
export function GitHub({ credentials }: { credentials: Answered<Array<CredentialSummary>> }) {
  const { value: stored } = credentials;
  if (stored === undefined) {
    return null;
  }
  const token = stored.find(({ provider }) => provider === GITHUB);
  return (
    <Item
      name="GitHub"
      icon={<GitHubMark />}
      value={token === undefined ? "Add token" : "Connected"}
      isToDo={token === undefined}
    >
      {(close) => (
        <>
          {token !== undefined && <p className="quiet">Token added {dayOf(token.updatedAt)}.</p>}
          <ButtonLink
            href={NEW_GITHUB_TOKEN}
            target="_blank"
            rel="noreferrer"
            hierarchy="secondary"
          >
            Make a token on GitHub
          </ButtonLink>
          <ValueForm
            label={token === undefined ? "GitHub token" : "New GitHub token"}
            save={(key) => saveKey(GITHUB, key)}
            onSaved={close}
            beside={token !== undefined && <RemoveKey provider={GITHUB} onRemoved={close} />}
          />
        </>
      )}
    </Item>
  );
}

function GitHubMark() {
  return (
    <svg className="logo" viewBox="-4 -4 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8" />
    </svg>
  );
}

/** Keys that cloud-agents itself uses, and those that jobs name. */
export function PlatformKeys({
  credentials,
  signIns,
}: {
  credentials: Answered<Array<CredentialSummary>>;
  signIns: Answered<Array<SignInRow>>;
}) {
  const keys =
    credentials.value === undefined || signIns.value === undefined
      ? undefined
      : platformKeys(credentials.value, signIns.value);
  return (
    <>
      <Notice problem={credentials.problem ?? signIns.problem} />
      {keys !== undefined && (
        <Group label="Platform keys" note="Used by cloud-agents itself. Agents can’t read them.">
          {keys.map(({ provider, updatedAt }) => (
            <Item key={provider} name={labelOf(provider)}>
              {(close) => (
                <>
                  <p className="quiet">
                    {KNOWN.get(provider)?.about} Added {dayOf(updatedAt)}.
                  </p>
                  <ValueForm
                    label="New value"
                    save={(key) => saveKey(provider, key)}
                    onSaved={close}
                    beside={<RemoveKey provider={provider} />}
                  />
                </>
              )}
            </Item>
          ))}
          <Item name="Add key" isAdd>
            {(close) => (
              <NewKey
                taken={
                  new Set([
                    GITHUB,
                    OWN,
                    ...(signIns.value ?? []).map(({ provider }) => provider),
                    ...(credentials.value ?? []).map(({ provider }) => provider),
                  ])
                }
                onSaved={close}
              />
            )}
          </Item>
        </Group>
      )}
    </>
  );
}

const OTHER = "";

function NewKey({ taken, onSaved }: { taken: ReadonlySet<string>; onSaved: () => void }) {
  const offered = [...KNOWN].filter(([provider]) => !taken.has(provider));
  const [picked, setPicked] = useState(offered[0]?.[0] ?? OTHER);
  const [typed, setTyped] = useState("");
  const [value, setValue] = useState("");
  const name = picked === OTHER ? typed.trim() : picked;
  const make = KNOWN.get(picked)?.make;
  const why =
    typed === "" || picked !== OTHER
      ? undefined
      : !NAME.test(name)
        ? "Use letters, digits, dots and hyphens."
        : taken.has(name)
          ? "That name is already in use. Check Models, Connections or Platform keys."
          : undefined;
  return (
    <SaveForm
      isReady={name !== "" && why === undefined && value.trim() !== ""}
      save={() => saveKey(name, value.trim())}
      onSaved={onSaved}
    >
      <label>
        <span>Key</span>
        <select value={picked} onChange={(event) => setPicked(event.target.value)}>
          {offered.map(([provider, { label }]) => (
            <option key={provider} value={provider}>
              {label}
            </option>
          ))}
          <option value={OTHER}>Other</option>
        </select>
      </label>
      {picked === OTHER ? (
        <label>
          <span>Name</span>
          <Input
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </label>
      ) : (
        <p className="quiet">
          {KNOWN.get(picked)?.about}
          {picked === "e2b" &&
            " The first start for each sandbox size can take longer while cloud-agents builds a private template for your team."}
        </p>
      )}
      {make !== undefined && (
        <ButtonLink href={make} target="_blank" rel="noreferrer" hierarchy="secondary">
          {picked === "e2b" ? "Open the E2B dashboard" : "Make a key on GitHub"}
        </ButtonLink>
      )}
      <label>
        <span>Value</span>
        <Input
          type="password"
          autoComplete="off"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
      {why !== undefined && <p className="quiet">{why}</p>}
    </SaveForm>
  );
}
