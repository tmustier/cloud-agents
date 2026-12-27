import { Button, Input } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { addressLine } from "../src/addresses.ts";
import type { Address, AddressPart, SavedAddress } from "../src/addresses.ts";
import type { ShownDetails } from "../src/details.ts";
import type { PhoneForms } from "../src/phone.ts";
import { api } from "./api.ts";
import { useAction } from "./hooks.ts";
import type { Problem } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Act, Item, Part } from "./settings-part.tsx";

const FIELDS: ReadonlyArray<{
  part: AddressPart;
  label: string;
  fills: string;
  isWide?: boolean;
}> = [
  { part: "street", label: "Street", fills: "address-line1", isWide: true },
  { part: "unit", label: "Apartment or unit, if any", fills: "address-line2", isWide: true },
  { part: "city", label: "City", fills: "address-level2" },
  { part: "region", label: "State or region", fills: "address-level1" },
  { part: "postcode", label: "ZIP or postcode", fills: "postal-code" },
  { part: "country", label: "Country", fills: "country-name" },
];

const describePhone = ({ international, national, country }: PhoneForms): string =>
  `${international}${country === undefined ? "" : ` · ${country.name}, ${national}`}`;

/** The owner's own details, which agents read when a form asks for them. */
export function YourDetails({
  details,
  problem,
  refresh,
}: {
  details: ShownDetails | undefined;
  problem: Problem | undefined;
  refresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState<string>();
  const close = () => setOpen(undefined);
  const addresses = details?.addresses ?? [];
  const keep = async (change: Parameters<typeof api.setDetails>[0]) => {
    await api.setDetails(change);
    await refresh();
  };
  return (
    <Part
      title="Your details"
      about="For forms, such as a booking or a delivery. Agents can read these, and look them up when a form asks."
    >
      <Notice problem={problem} />
      {details === undefined && problem === undefined && <p className="quiet">Loading…</p>}
      {details !== undefined && (
        <>
          <OneLine
            name="Phone"
            state={details.phone === undefined ? undefined : describePhone(details.phone)}
            value={details.phone?.international}
            label="Phone number, with + and the country code"
            fills="tel"
            placeholder="+44 7700 900123"
            isOpen={open === "phone"}
            onOpen={() => setOpen("phone")}
            onClose={close}
            save={(phone) => keep({ phone })}
          />
          <OneLine
            name="Email"
            state={details.email}
            value={details.email}
            label="Email address"
            fills="email"
            isOpen={open === "email"}
            onOpen={() => setOpen("email")}
            onClose={close}
            save={(email) => keep({ email })}
          />
          {addresses.map((saved, at) => (
            <Item
              key={saved.id}
              name={saved.name}
              state={`${addressLine(saved.address)}${at === 0 && addresses.length > 1 ? " · default" : ""}`}
              acts={
                <>
                  <button
                    type="button"
                    className="plain"
                    onClick={() => setOpen(open === saved.id ? undefined : saved.id)}
                  >
                    Change
                  </button>
                  {at > 0 && (
                    <Act
                      label="Make default"
                      run={() =>
                        keep({ addresses: [saved, ...addresses.filter((one) => one !== saved)] })
                      }
                    />
                  )}
                  <Act
                    label="Remove"
                    isRisky
                    run={() => keep({ addresses: addresses.filter((one) => one !== saved) })}
                  />
                </>
              }
            >
              {open === saved.id && (
                <AddressForm
                  saved={saved}
                  save={(changed) =>
                    keep({ addresses: addresses.map((one) => (one === saved ? changed : one)) })
                  }
                  onClose={close}
                />
              )}
            </Item>
          ))}
          {open === "address" ? (
            <AddressForm
              save={(added) => keep({ addresses: [...addresses, added] })}
              onClose={close}
            />
          ) : (
            <button type="button" className="plain add" onClick={() => setOpen("address")}>
              Add an address
            </button>
          )}
        </>
      )}
    </Part>
  );
}

function OneLine({
  name,
  state = "Not set.",
  value = "",
  label,
  fills,
  placeholder,
  isOpen,
  onOpen,
  onClose,
  save,
}: {
  name: string;
  state?: string;
  value?: string;
  label: string;
  fills: "tel" | "email";
  placeholder?: string;
  isOpen: boolean;
  onOpen: () => void;
  onClose: () => void;
  save: (text: string) => Promise<void>;
}) {
  return (
    <Item
      name={name}
      state={state}
      acts={
        <>
          <button type="button" className="plain" onClick={isOpen ? onClose : onOpen}>
            {value === "" ? "Add" : "Change"}
          </button>
          {value !== "" && <Act label="Remove" isRisky run={() => save("")} />}
        </>
      }
    >
      {isOpen && <LineForm {...{ value, label, fills, placeholder, save, onClose }} />}
    </Item>
  );
}

function LineForm({
  value,
  label,
  fills,
  placeholder,
  save,
  onClose,
}: {
  value: string;
  label: string;
  fills: "tel" | "email";
  placeholder?: string;
  save: (text: string) => Promise<void>;
  onClose: () => void;
}) {
  const [text, setText] = useState(value);
  return (
    <SaveForm isReady={text.trim() !== ""} save={() => save(text.trim())} onClose={onClose}>
      <label>
        <span>{label}</span>
        <Input
          type={fills}
          autoComplete={fills}
          placeholder={placeholder}
          value={text}
          onChange={(event) => setText(event.target.value)}
          autoFocus
        />
      </label>
    </SaveForm>
  );
}

function AddressForm({
  saved,
  save,
  onClose,
}: {
  saved?: SavedAddress;
  save: (address: SavedAddress) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(saved?.name ?? "");
  const [address, setAddress] = useState<Address>(saved?.address ?? {});
  const isReady = Object.values(address).some((part) => part.trim() !== "");
  return (
    <SaveForm
      isReady={isReady}
      save={() =>
        save({
          id: saved?.id ?? crypto.randomUUID(),
          name: name.trim() === "" ? "Home" : name.trim(),
          address,
        })
      }
      onClose={onClose}
    >
      <div className="address">
        <label data-wide="">
          <span>What you call it</span>
          <Input
            autoComplete="off"
            placeholder="Home"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {FIELDS.map(({ part, label, fills, isWide }) => (
          <label key={part} data-wide={isWide === true ? "" : undefined}>
            <span>{label}</span>
            <Input
              autoComplete={fills}
              value={address[part] ?? ""}
              onChange={(event) => setAddress({ ...address, [part]: event.target.value })}
            />
          </label>
        ))}
      </div>
    </SaveForm>
  );
}

function SaveForm({
  isReady,
  save,
  onClose,
  children,
}: {
  isReady: boolean;
  save: () => Promise<void>;
  onClose: () => void;
  children: ReactNode;
}) {
  const action = useAction();
  return (
    <form
      className="fields"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void action.run(save).then((isSaved) => isSaved && onClose());
      }}
    >
      {children}
      <Notice problem={action.problem} />
      <div className="does">
        <Button type="submit" disabled={action.pending || !isReady}>
          Save
        </Button>
        <button type="button" className="plain" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
