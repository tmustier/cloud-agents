import { Input } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { addressLine } from "../src/addresses.ts";
import type { Address, AddressPart, SavedAddress } from "../src/addresses.ts";
import type { ShownDetails } from "../src/details.ts";
import { answers } from "./answers.ts";
import { api } from "./api.ts";
import { Notice } from "./notice.tsx";
import { Act, Group, Item, SaveForm } from "./settings-part.tsx";
import type { Answered } from "./question.ts";

const FIELDS: ReadonlyArray<{
  part: AddressPart;
  label: string;
  fills: string;
  isWide?: boolean;
}> = [
  { part: "street", label: "Street", fills: "address-line1", isWide: true },
  { part: "unit", label: "Apartment or unit", fills: "address-line2", isWide: true },
  { part: "city", label: "City", fills: "address-level2" },
  { part: "region", label: "State or region", fills: "address-level1" },
  { part: "postcode", label: "ZIP or postcode", fills: "postal-code" },
  { part: "country", label: "Country", fills: "country-name" },
];

async function keep(change: Parameters<typeof api.setDetails>[0]): Promise<void> {
  const saved = await api.setDetails(change);
  answers.details.change(() => saved);
}

/** The owner's own details, which agents read when a form asks for them. */
export function YourDetails({ details: read }: { details: Answered<ShownDetails> }) {
  const { value: details } = read;
  const addresses = details?.addresses ?? [];
  return (
    <>
      <Notice problem={read.problem} />
      {details !== undefined && (
        <>
          <Group title="Contact">
            <OneLine
              name="Phone"
              value={details.phone?.international}
              label="Phone number, with country code"
              fills="tel"
              placeholder="+44 7700 900123"
              save={(phone) => keep({ phone })}
            />
            <OneLine
              name="Email"
              value={details.email}
              label="Email address"
              fills="email"
              save={(email) => keep({ email })}
            />
          </Group>
          <Group title="Addresses" note="Agents use these to fill in forms.">
            {addresses.map((saved, at) => (
              <Item
                key={saved.id}
                name={saved.name}
                detail={addressLine(saved.address)}
                value={at === 0 && addresses.length > 1 ? "Default" : undefined}
              >
                {(close) => (
                  <AddressForm
                    saved={saved}
                    save={(changed) =>
                      keep({ addresses: addresses.map((one) => (one === saved ? changed : one)) })
                    }
                    onSaved={close}
                    beside={
                      <>
                        {at > 0 && (
                          <Act
                            label="Make default"
                            run={() =>
                              keep({
                                addresses: [saved, ...addresses.filter((one) => one !== saved)],
                              })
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
                  />
                )}
              </Item>
            ))}
            <Item name="Add address" isAdd>
              {(close) => (
                <AddressForm
                  save={(added) => keep({ addresses: [...addresses, added] })}
                  onSaved={close}
                />
              )}
            </Item>
          </Group>
        </>
      )}
    </>
  );
}

function OneLine({
  name,
  value,
  label,
  fills,
  placeholder,
  save,
}: {
  name: string;
  value: string | undefined;
  label: string;
  fills: "tel" | "email";
  placeholder?: string;
  save: (text: string) => Promise<void>;
}) {
  return (
    <Item name={name} value={value ?? "Add"} isToDo={value === undefined}>
      {(close) => (
        <LineForm
          {...{ value, label, fills, placeholder, save }}
          onSaved={close}
          beside={
            value !== undefined && (
              <Act
                label="Remove"
                isRisky
                run={async () => {
                  await save("");
                  close();
                }}
              />
            )
          }
        />
      )}
    </Item>
  );
}

function LineForm({
  value = "",
  label,
  fills,
  placeholder,
  save,
  onSaved,
  beside,
}: {
  value: string | undefined;
  label: string;
  fills: "tel" | "email";
  placeholder: string | undefined;
  save: (text: string) => Promise<void>;
  onSaved: () => void;
  beside: ReactNode;
}) {
  const [text, setText] = useState(value);
  return (
    <SaveForm
      isReady={text.trim() !== ""}
      save={() => save(text.trim())}
      onSaved={onSaved}
      beside={beside}
    >
      <label>
        <span>{label}</span>
        <Input
          type={fills}
          autoComplete={fills}
          placeholder={placeholder}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
    </SaveForm>
  );
}

function AddressForm({
  saved,
  save,
  onSaved,
  beside,
}: {
  saved?: SavedAddress;
  save: (address: SavedAddress) => Promise<void>;
  onSaved: () => void;
  beside?: ReactNode;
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
      onSaved={onSaved}
      beside={beside}
    >
      <div className="address">
        <label data-wide="">
          <span>Name</span>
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
