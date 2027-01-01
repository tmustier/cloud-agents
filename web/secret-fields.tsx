import { Input } from "@earendil-works/elanor-react";
import { withSlash } from "./card-expiry.ts";
import { SwitchLine } from "./settings-part.tsx";

/** The ways an agent can use a secret, as the form for a new one offers them. */
export const KINDS = {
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
export type Kind = keyof typeof KINDS;

export const isKind = (kind: string): kind is Kind => Object.hasOwn(KINDS, kind);

export function AskSwitch(values: Omit<Parameters<typeof SwitchLine>[0], "label">) {
  return <SwitchLine label="Ask me each time" {...values} />;
}

type CardEntry = { number: string; expiry: string; code: string; name: string };

export const NO_CARD: CardEntry = { number: "", expiry: "", code: "", name: "" };

export const isEntered = (card: CardEntry): boolean =>
  Object.values(card).every((part) => part.trim() !== "");

/** The browser offers a card it has saved, as these are named like a payment form's. */
export function CardFields({
  card,
  onChange,
}: {
  card: CardEntry;
  onChange: (card: CardEntry) => void;
}) {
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
          onChange={(event) => onChange({ ...card, expiry: withSlash(event.target.value) })}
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
