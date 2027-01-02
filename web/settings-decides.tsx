import { useState } from "react";
import type { HowOwnerDecides } from "../src/how-owner-decides.ts";
import { answers } from "./answers.ts";
import { api } from "./api.ts";
import { useAction } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import type { Answered } from "./question.ts";
import { dayOf, Group, Item, SaveForm, SwitchLine } from "./settings-part.tsx";

async function keep(change: Parameters<typeof api.setHowYouDecide>[0]): Promise<void> {
  const saved = await api.setHowYouDecide(change);
  answers.decides.change(() => saved);
}

const count = new Intl.NumberFormat("en");

function lengthOf({ text, changedAt }: HowOwnerDecides): string {
  if (text === "") {
    return "Nothing yet";
  }
  const words = text.split(/\s+/).length;
  const length = `${count.format(words)} ${words === 1 ? "word" : "words"}`;
  return changedAt === undefined ? length : `${length} · changed ${dayOf(changedAt)}`;
}

export function HowYouDecide({ decides: read }: { decides: Answered<HowOwnerDecides> }) {
  const { value } = read;
  return (
    <>
      <Notice problem={read.problem} />
      {value !== undefined && (
        <Group
          label="How you decide"
          note={
            value.text === ""
              ? "New agents read this beside your instructions. To start, ask an agent to draft it from your conversations."
              : "New agents read this beside your instructions."
          }
        >
          <Item name="What agents read" detail={lengthOf(value)}>
            {(close) => <TextForm text={value.text} onSaved={close} />}
          </Item>
          <Weekly isOn={value.weekly} />
        </Group>
      )}
    </>
  );
}

function TextForm({ text, onSaved }: { text: string; onSaved: () => void }) {
  const [written, setWritten] = useState(text);
  return (
    <SaveForm
      isReady={written.trim() !== text}
      save={() => keep({ text: written })}
      onSaved={onSaved}
    >
      <label>
        <span>Observations, with your own words quoted</span>
        <textarea
          value={written}
          rows={4}
          autoCapitalize="sentences"
          onChange={(event) => setWritten(event.target.value)}
        />
      </label>
    </SaveForm>
  );
}

function Weekly({ isOn }: { isOn: boolean }) {
  const action = useAction();
  return (
    <div className="item">
      <div className="item-body">
        <SwitchLine
          label="Suggest edits every week"
          isOn={action.pending ? !isOn : isOn}
          isPending={action.pending}
          disabled={action.pending}
          onChange={(next) => void action.run(() => keep({ weekly: next }))}
        />
        <p className="quiet">
          An agent reads what you wrote and decided that week. Each edit needs your approval.
        </p>
        <Notice problem={action.problem} />
      </div>
    </div>
  );
}
