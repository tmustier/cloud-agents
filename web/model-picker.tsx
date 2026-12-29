import { Dropdown, SegmentedControl } from "@earendil-works/elanor-react";
import { AutoAwesomeIcon } from "@earendil-works/elanor-icons-react/auto-awesome";
import { UnfoldMoreIcon } from "@earendil-works/elanor-icons-react/unfold-more";
import { listedProviders, rankedModels } from "pi-roam-plugins/providers/model-list.ts";
import type { ListedModel } from "pi-roam-plugins/providers/model-list.ts";
import { useMemo, useState } from "react";
import { modelName } from "../clients/pi-roam/model-name.ts";
import { ChevronIcon } from "./icons.tsx";
import { recentChoices } from "./last-choice.ts";
import { byAge, FAMILIES, providerIn } from "./model-families.ts";
import { PlanLeft, PlansRead } from "./plan-limits.tsx";
import { Picker, PickList, useClosePicker } from "./picker.tsx";
import type { PickGroup, PickRow } from "./picker.tsx";
import type { ModelOption, Speed } from "../src/protocol.ts";

export type Choice = { model: string; thinking: string; speed: Speed };

export function fittingSpeed(model: ModelOption | undefined, speed: string | undefined): Speed {
  return model?.speeds?.find((one) => one === speed) ?? "standard";
}

const capital = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1);

const SHORT = new Map([
  ["minimal", "min"],
  ["medium", "med"],
  ["xhigh", "x-high"],
]);
const fullWordOf = (mode: string) => (mode === "xhigh" ? "Extra high" : capital(mode));
const wordOf = (mode: string) => SHORT.get(mode) ?? mode;
const modeOf = ({ thinking, speed }: Choice) =>
  [thinking, ...(speed === "standard" ? [] : [speed])]
    .map((mode) => capital(wordOf(mode)))
    .join(" · ");
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** `level`, or the nearest one below it that `model` takes. */
export function fittingLevel(model: ModelOption | undefined, level: string): string {
  if (model === undefined || model.thinking.includes(level)) {
    return level;
  }
  const below = LEVELS.slice(0, LEVELS.indexOf(level === "persistent" ? "medium" : level) + 1);
  return below.findLast((one) => model.thinking.includes(one)) ?? model.thinking[0] ?? level;
}

type Picks = {
  models: ReadonlyArray<ModelOption>;
  value: Choice;
  onChange: (choice: Choice) => void;
};

/** Picks a model, its thinking level and, where it has several, its speed. */
export function ModelPicker({
  shape = "line",
  ...picks
}: Picks & {
  /** `card` fills lines of a `.setup`, with every level and speed one press away; `rows` fills a `.settings-card`. */
  shape?: "line" | "card" | "rows";
}) {
  const { models, value } = picks;
  const chosen = models.find((model) => model.id === value.model);
  if (shape === "rows") {
    const name = chosen?.name ?? modelName(value.model);
    const isOfferedTwice = models.filter((model) => model.name === name).length > 1;
    return (
      <>
        <Picker
          label={`Model: ${name}`}
          title="Model"
          className="item-head"
          opener={
            <>
              <span className="what">Model</span>
              <span className="value quiet">
                {isOfferedTwice ? `${name} · ${chosen?.provider}` : name}
              </span>
              <UnfoldMoreIcon />
            </>
          }
        >
          <PlansRead>
            <Models {...picks} />
          </PlansRead>
        </Picker>
        <Modes {...picks} chosen={chosen} as={SettingRow} />
      </>
    );
  }
  const inCard = shape === "card";
  return (
    <>
      <Picker
        label="Model"
        title="Model"
        className={inCard ? "setup-line" : undefined}
        opener={
          <>
            {inCard && <AutoAwesomeIcon />}
            <span className="gist">{chosen?.name ?? modelName(value.model)}</span>
            {chosen !== undefined && (
              <span className={inCard ? "from" : "from only-wide"}>{chosen.provider}</span>
            )}
            {inCard && chosen !== undefined && chosen.thinking.length > 1 && (
              <span className="from mode">{modeOf(value)}</span>
            )}
            {inCard ? <UnfoldMoreIcon /> : <ChevronIcon />}
          </>
        }
      >
        <PlansRead>
          <Models {...picks} />
        </PlansRead>
      </Picker>
      <Modes {...picks} chosen={chosen} as={inCard ? Row : Menu} />
    </>
  );
}

type ModelRow = PickRow & { choice: Choice };

/** The models picked last and the newest of each provider; all of one provider's once its name is pressed. */
function Models({ models, value, onChange }: Picks) {
  const close = useClosePicker();
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<string>();
  const providers = useMemo(
    () =>
      listedProviders(rowsOf(models)).map((group) => {
        const { newest, older } = byAge(group.models, ({ info }) => info.name);
        const family = FAMILIES.get(group.provider) ?? group.providerLabel;
        return { ...group, family, newest, older, models: [...newest, ...older] };
      }),
    [models],
  );
  const [recent] = useState(() => [
    value,
    ...recentChoices(models).filter(({ model }) => model !== value.model),
  ]);
  const rowOf = ({ info }: ListedModel, from?: string): ModelRow => {
    const model = models.find((one) => one.id === info.model);
    return {
      key: info.model,
      label: info.name,
      from,
      choice: {
        model: info.model,
        thinking: fittingLevel(model, value.thinking),
        speed: fittingSpeed(model, value.speed),
      },
    };
  };
  const groups = (): Array<PickGroup<ModelRow>> => {
    const ranked = rankedModels(providers, query);
    if (ranked !== undefined) {
      return [{ rows: ranked.map((model) => rowOf(model, model.providerLabel)) }];
    }
    const shown = providers.find(({ provider }) => provider === only);
    if (shown !== undefined) {
      const { provider, family, newest, older } = shown;
      return [
        {
          label: family,
          aside: <PlanLeft provider={provider} />,
          rows: newest.map((model) => rowOf(model)),
        },
        ...(older.length === 0 ? [] : [{ label: "Older", rows: older.map((one) => rowOf(one)) }]),
      ];
    }
    const isRecent = ({ info }: ListedModel) =>
      recent.length > 1 && recent.some(({ model }) => model === info.model);
    return [
      ...(recent.length > 1
        ? [
            {
              label: "Recent",
              rows: recent.map((choice) => {
                const model = models.find((one) => one.id === choice.model);
                return {
                  key: choice.model,
                  label: model?.name ?? modelName(choice.model),
                  from: model?.provider,
                  note: modeOf(choice),
                  choice,
                };
              }),
            },
          ]
        : []),
      ...providers.map(({ provider, family, newest }) => ({
        label: family,
        aside: <PlanLeft provider={provider} />,
        rows: newest.flatMap((model) => (isRecent(model) ? [] : rowOf(model))),
      })),
    ].filter(({ rows }) => rows.length > 0);
  };
  return (
    <PickList
      search="Search models"
      query={query}
      onQuery={setQuery}
      groups={groups()}
      value={value.model}
      onPick={({ choice }) => {
        if (choice.model !== value.model) {
          onChange(choice);
        }
        close();
      }}
      above={
        providers.length > 1 &&
        query === "" && (
          <div className="picker-tabs" role="group" aria-label="Whose models">
            {providers.map(({ provider, family }) => (
              <button
                key={provider}
                type="button"
                aria-pressed={provider === only}
                onClick={() => setOnly(provider === only ? undefined : provider)}
              >
                {family}
              </button>
            ))}
          </div>
        )
      }
      empty="No model matches."
    />
  );
}

/** The thinking level and the speed of what is picked, where there is more than one. */
function Modes({
  chosen,
  value,
  onChange,
  as: Pick,
}: Picks & { chosen: ModelOption | undefined; as: typeof Row | typeof Menu | typeof SettingRow }) {
  const levels = chosen?.thinking ?? [];
  const speeds = chosen?.speeds ?? [];
  return (
    <>
      {levels.length > 1 && (
        <Pick
          label="Thinking level"
          options={levels}
          value={value.thinking}
          choose={(thinking) => onChange({ ...value, thinking })}
        />
      )}
      {speeds.length > 1 && (
        <Pick
          label="Speed"
          options={speeds}
          value={value.speed}
          choose={(speed) => onChange({ ...value, speed })}
        />
      )}
    </>
  );
}

type Mode<T extends string> = {
  label: string;
  options: ReadonlyArray<T>;
  value: T;
  choose: (next: T) => void;
};

function Row<T extends string>({ label, options, value, choose }: Mode<T>) {
  return (
    <SegmentedControl.Root
      aria-label={label}
      className="levels"
      value={[value]}
      onValueChange={([next]) => {
        const found = options.find((option) => option === next);
        if (found !== undefined && found !== value) {
          choose(found);
        }
      }}
    >
      {options.map((option) => (
        <SegmentedControl.Item
          key={option}
          value={option}
          title={option === "persistent" ? "Uses more quota" : undefined}
        >
          {capital(wordOf(option))}
        </SegmentedControl.Item>
      ))}
    </SegmentedControl.Root>
  );
}

function Menu<T extends string>({ label, options, value, choose }: Mode<T>) {
  return (
    <Dropdown.Root
      value={value}
      onValueChange={(next) => {
        const found = options.find((option) => option === next);
        if (found !== undefined && found !== value) {
          choose(found);
        }
      }}
    >
      <Dropdown.Trigger aria-label={label} variant="ghost" density="compact" className="pick level">
        {capital(wordOf(value))}
        <ChevronIcon />
      </Dropdown.Trigger>
      <ModeList label={label} options={options} />
    </Dropdown.Root>
  );
}

/** A row that names the mode and says what is picked; the whole row opens the rest. */
function SettingRow<T extends string>({ label, options, value, choose }: Mode<T>) {
  return (
    <Dropdown.Root
      value={value}
      onValueChange={(next) => {
        const found = options.find((option) => option === next);
        if (found !== undefined && found !== value) {
          choose(found);
        }
      }}
    >
      <Dropdown.Trigger aria-label={label} variant="ghost" className="item-head">
        <span className="what" aria-hidden="true">
          {label}
        </span>
        <span className="value quiet">{fullWordOf(value)}</span>
        <UnfoldMoreIcon />
      </Dropdown.Trigger>
      <ModeList label={label} options={options} className="modes-below" />
    </Dropdown.Root>
  );
}

function ModeList({
  label,
  options,
  className,
}: {
  label: string;
  options: ReadonlyArray<string>;
  className?: string;
}) {
  return (
    <Dropdown.Portal>
      <Dropdown.Positioner>
        <Dropdown.Popup className={className}>
          <Dropdown.List aria-label={label}>
            {options.map((option) => (
              <Dropdown.Item key={option} value={option}>
                <Dropdown.ItemText>{fullWordOf(option)}</Dropdown.ItemText>
                {option === "persistent" && <span className="quiet">Uses more quota</span>}
                <Dropdown.ItemIndicator />
              </Dropdown.Item>
            ))}
          </Dropdown.List>
        </Dropdown.Popup>
      </Dropdown.Positioner>
    </Dropdown.Portal>
  );
}

function rowsOf(models: ReadonlyArray<ModelOption>) {
  return [...Map.groupBy(models, ({ id }) => providerIn(id))].map(([provider, own]) => ({
    provider,
    name: own[0]?.provider ?? provider,
    providerName: provider,
    models: own.map((model) => ({
      model: model.id,
      name: model.name,
      reasoning: model.thinking.length > 1,
      contextWindow: model.contextWindow,
    })),
  }));
}
