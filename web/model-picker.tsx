import { Dropdown, SegmentedControl } from "@earendil-works/elanor-react";
import { UnfoldMoreIcon } from "@earendil-works/elanor-icons-react/unfold-more";
import { listedProviders, rankedModels } from "pi-roam-plugins/providers/model-list.ts";
import type { ListedModel } from "pi-roam-plugins/providers/model-list.ts";
import { useMemo, useState } from "react";
import { modelName } from "../clients/pi-roam/model-name.ts";
import { ChevronIcon } from "./icons.tsx";
import { recentChoices } from "./last-choice.ts";
import { MakerLogo } from "./maker-logo.tsx";
import { byAge, FAMILIES, providerIn } from "./model-families.ts";
import { byUsageThenName, mainPicks, orderOlder, usageFrom } from "./model-order.ts";
import type { Choice, UsedAgent } from "./model-order.ts";
import { glideRow } from "./row-glide.ts";
import { PlanLeft, PlansRead } from "./plan-limits.tsx";
import { Picker, PickList, useClosePicker } from "./picker.tsx";
import type { PickGroup, PickRow } from "./picker.tsx";
import type { ModelOption, Speed } from "../src/protocol.ts";

export type { Choice };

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
const NO_AGENTS: ReadonlyArray<UsedAgent> = [];
// agent-default (not a user rule): 2026-12-30 — how many models of a large provider show in the all-providers view before a link opens that provider.
const SHOW_IN_ALL = 6;

/** `level`, or the nearest one below it that `model` takes. */
export function fittingLevel(model: ModelOption | undefined, level: string): string {
  if (model === undefined || model.thinking.includes(level)) {
    return level;
  }
  const below = LEVELS.slice(0, LEVELS.indexOf(level === "persistent" ? "medium" : level) + 1);
  return below.findLast((one) => model.thinking.includes(one)) ?? model.thinking[0] ?? level;
}

const hasModes = (model: ModelOption | undefined) =>
  (model?.thinking.length ?? 0) > 1 || (model?.speeds?.length ?? 0) > 1;

const fitToValue = (model: ModelOption | undefined, id: string, value: Choice): Choice => ({
  model: id,
  thinking: fittingLevel(model, value.thinking),
  speed: fittingSpeed(model, value.speed),
});

export type Picks = {
  models: ReadonlyArray<ModelOption>;
  agents?: ReadonlyArray<UsedAgent> | undefined;
  value: Choice;
  onChange: (choice: Choice) => void;
};

/** Picks a model, its thinking level and, where it has several, its speed. */
export function ModelPicker({
  inCard = false,
  ...picks
}: Picks & {
  /** Fills lines of a card (`.setup`), with every level and speed one press away. */
  inCard?: boolean;
}) {
  const { models, value } = picks;
  const chosen = models.find((model) => model.id === value.model);
  return (
    <>
      <Picker
        label="Model"
        title="Model"
        className={inCard ? "setup-line" : undefined}
        opener={
          <>
            {inCard && <MakerLogo provider={providerIn(value.model)} />}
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

type Listed = PickRow & { choice: Choice };

/** The user's main picks up top and providers ordered by use, then alphabetically; all of one provider's once its pill is pressed. */
function Models({ models, agents = NO_AGENTS, value, onChange }: Picks) {
  const close = useClosePicker();
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<string>();
  const usage = useMemo(() => usageFrom(agents), [agents]);
  const byId = useMemo(() => new Map(models.map((one) => [one.id, one])), [models]);
  const providers = useMemo(() => {
    const groups = listedProviders(rowsOf(models)).map((group) => {
      const parted = byAge(group.models, ({ info }) => info.name);
      const newest = byUsageThenName(
        parted.newest,
        ({ info }) => info.model,
        ({ info }) => info.name,
        usage.models,
      );
      const older = orderOlder(
        parted.older,
        ({ info }) => info.model,
        ({ info }) => info.name,
        usage.models,
      );
      const family = FAMILIES.get(group.provider) ?? group.providerLabel;
      return { ...group, family, newest, older, models: [...newest, ...older] };
    });
    return byUsageThenName(
      groups,
      ({ provider }) => provider,
      ({ family }) => family,
      usage.providers,
    );
  }, [models, usage]);
  const [recent] = useState(() => recentChoices(models));
  const recentById = useMemo(() => new Map(recent.map((one) => [one.model, one])), [recent]);
  const newestIds = useMemo(
    () => new Set(providers.flatMap(({ newest }) => newest.map(({ info }) => info.model))),
    [providers],
  );
  const top = useMemo(
    () =>
      mainPicks({
        models,
        newestIds,
        value,
        recent,
        usage,
        fitChoice: (model, id) => fitToValue(model, id, value),
      }),
    [models, newestIds, value, recent, usage],
  );
  const rowOf = ({ info }: ListedModel, from?: string): Listed => {
    const model = byId.get(info.model);
    const saved = info.model === value.model ? value : recentById.get(info.model);
    return {
      key: info.model,
      label: info.name,
      from,
      ...(from !== undefined && { icon: <MakerLogo provider={providerIn(info.model)} /> }),
      choice: saved ?? fitToValue(model, info.model, value),
    };
  };
  const groups = (): Array<PickGroup<Listed>> => {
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
          icon: <MakerLogo provider={provider} />,
          aside: <PlanLeft provider={provider} />,
          indented: true,
          rows: newest.map((model) => rowOf(model)),
        },
        ...(older.length === 0
          ? []
          : [{ label: "Older", indented: true, rows: older.map((one) => rowOf(one)) }]),
      ];
    }
    const topIds = new Set(top.map(({ choice }) => choice.model));
    return [
      ...(top.length > 0
        ? [
            {
              label: "Your picks",
              rows: top.map(({ model, choice, hasSavedMode }) => ({
                key: choice.model,
                label: model?.name ?? modelName(choice.model),
                from: model?.provider,
                icon: <MakerLogo provider={providerIn(choice.model)} />,
                ...(hasSavedMode && hasModes(model) && { note: modeOf(choice) }),
                choice,
              })),
            },
          ]
        : []),
      ...providers.map(({ provider, family, newest }) => {
        const remaining = newest.filter(({ info }) => !topIds.has(info.model));
        const isTrimmed = remaining.length > SHOW_IN_ALL;
        const visible = isTrimmed ? remaining.slice(0, SHOW_IN_ALL) : remaining;
        return {
          label: family,
          icon: <MakerLogo provider={provider} />,
          aside: <PlanLeft provider={provider} />,
          indented: true,
          rows: visible.map((model) => rowOf(model)),
          ...(isTrimmed && {
            footer: (
              <button type="button" className="picker-more" onClick={() => setOnly(provider)}>
                <span>
                  All {newest.length} in {family}
                </span>
                <ChevronIcon />
              </button>
            ),
          }),
        };
      }),
    ].filter(({ rows }) => rows.length > 0);
  };
  return (
    <PickList
      search="Search models"
      query={query}
      onQuery={setQuery}
      groups={groups()}
      scrollKey={query === "" ? (only ?? "all") : "search"}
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
          <div ref={glideRow} className="picker-tabs" role="group" aria-label="Whose models">
            <button
              type="button"
              aria-pressed={only === undefined}
              onClick={() => setOnly(undefined)}
            >
              All
            </button>
            {providers.map(({ provider, family }) => (
              <button
                key={provider}
                ref={(button) => {
                  if (provider === only) {
                    button?.scrollIntoView({ block: "nearest", inline: "nearest" });
                  }
                }}
                type="button"
                aria-pressed={provider === only}
                onClick={() => setOnly(provider === only ? undefined : provider)}
              >
                <MakerLogo provider={provider} />
                <span>{family}</span>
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
}: Picks & { chosen: ModelOption | undefined; as: typeof Row | typeof Menu }) {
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
