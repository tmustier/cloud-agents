import { Button, Input } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { Directory } from "./api.ts";
import { useAction } from "./hooks.ts";
import { Notice } from "./notice.tsx";

/** Shown before you look for one. */
// agent-default (not a user rule): 2026-12-27
const FIRST: ReadonlyArray<string> = [
  "gmail",
  "google-calendar",
  "google-drive",
  "superhuman",
  "notion",
  "linear",
  "granola",
  "attio",
  "stripe",
  "airtable",
  "todoist",
  "calendly",
];

const IS_IPHONE = /iPhone|iPad/.test(navigator.userAgent);

/** Apps that open in place of their own sign-in page on an iPhone, which a page can't prevent. */
const TAKEN_BY_AN_APP = new Map([
  [
    "superhuman",
    "On an iPhone, Superhuman’s app opens instead of the sign-in. Connect it on a computer once; agents then have it wherever you are.",
  ],
]);

export function ServiceIcon({ id }: { id: string }) {
  const [isMissing, setMissing] = useState(false);
  return isMissing ? (
    <span className="logo" aria-hidden="true">
      {id.slice(0, 1).toUpperCase()}
    </span>
  ) : (
    <img
      className="logo"
      src={`/connector-icons/${id}.png`}
      alt=""
      loading="lazy"
      onError={() => setMissing(true)}
    />
  );
}

const has = (words: ReadonlyArray<string>, ...texts: ReadonlyArray<string>): boolean => {
  const text = texts.join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
};

/** Every service that can be connected, to look through or search. */
export function ServiceDirectory({
  directory,
  connected,
  connect,
  form,
  onClose,
}: {
  directory: Directory;
  /** The ids of those connected already, which take another account under Manage. */
  connected: ReadonlySet<string>;
  connect: (id: string) => Promise<void>;
  /** What one of them asks for before it is connected. */
  form: (id: string) => ReactNode;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [isWhole, setWhole] = useState(false);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const byId = new Map(directory.services.map((one) => [one.id, one]));
  const all = [
    ...FIRST.flatMap((id) => byId.get(id) ?? []),
    ...directory.services.filter(({ id }) => !FIRST.includes(id)),
  ];
  const found = words.length === 0 ? all : all.filter((one) => has(words, one.name, one.about));
  const shown = words.length > 0 || isWhole ? found : found.slice(0, FIRST.length);
  const closed = words.length === 0 ? [] : directory.closed.filter(({ name }) => has(words, name));
  return (
    <div className="fields directory">
      <Input
        inputMode="search"
        aria-label="Search services"
        placeholder={`Search ${all.length} services`}
        autoComplete="off"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <ul>
        {shown.map(({ id, name, about }) => (
          <li key={id}>
            <Service
              id={id}
              name={name}
              about={about}
              isConnected={connected.has(id)}
              connect={() => connect(id)}
            />
            {IS_IPHONE && !connected.has(id) && TAKEN_BY_AN_APP.has(id) && (
              <p className="quiet">{TAKEN_BY_AN_APP.get(id)}</p>
            )}
            {form(id)}
          </li>
        ))}
        {closed.map(({ name, why }) => (
          <li key={name}>
            <div className="service">
              <span className="logo" aria-hidden="true">
                {name.slice(0, 1)}
              </span>
              <span className="what">
                <strong>{name}</strong>
                <span className="quiet">{why}</span>
              </span>
            </div>
          </li>
        ))}
      </ul>
      {found.length === 0 && closed.length === 0 && (
        <p className="quiet">Nothing by that name. You can still add it by its address.</p>
      )}
      <div className="does">
        {shown.length < found.length && (
          <button type="button" className="plain" onClick={() => setWhole(true)}>
            Show all {all.length}
          </button>
        )}
        <button type="button" className="plain" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}

function Service({
  id,
  name,
  about,
  isConnected,
  connect,
}: {
  id: string;
  name: string;
  about: string;
  isConnected: boolean;
  connect: () => Promise<void>;
}) {
  const action = useAction();
  return (
    <>
      <div className="service">
        <ServiceIcon id={id} />
        <span className="what">
          <strong>{name}</strong>
          <span className="quiet">{about}</span>
        </span>
        {isConnected ? (
          <span className="quiet">Added</span>
        ) : (
          <Button
            hierarchy="secondary"
            aria-label={`Connect ${name}`}
            disabled={action.pending}
            onClick={() => void action.run(connect)}
          >
            {action.pending ? "Opening…" : "Connect"}
          </Button>
        )}
      </div>
      <Notice problem={action.problem} />
    </>
  );
}
