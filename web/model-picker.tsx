import { Dropdown, SegmentedControl } from "@earendil-works/elanor-react";
import { UnfoldMoreIcon } from "@earendil-works/elanor-icons-react/unfold-more";
import { listedProviders, rankedModels } from "pi-roam-plugins/providers/model-list.ts";
import type { ListedModel } from "pi-roam-plugins/providers/model-list.ts";
import { useMemo, useState } from "react";
import { modelName } from "../clients/pi-roam/shared/model-name.ts";
import { MODELS_PATH } from "../src/page-route.ts";
import { BackIcon, ChevronIcon, ModelsIcon } from "./icons.tsx";
import { recentChoices } from "./last-choice.ts";
import { MakerLogo } from "./maker-logo.tsx";
import { byAge, FAMILIES, providerIn } from "./model-families.ts";
import { byUsageThenName, groupByMaker, mainPicks, orderOlder, usageFrom } from "./model-order.ts";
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
  saving?: boolean;
  onChange: (choice: Choice) => void;
};

export function ModelPicker({
  inCard = false,
  asChip = false,
  ...picks
}: Picks & {
  inCard?: boolean;
  /** The levels and speeds are in its sheet instead of below it. */
  asChip?: boolean;
}) {
  const { models, value } = picks;
  const chosen = models.find((model) => model.id === value.model);
  const empty = models.length === 0 && chosen === undefined;
  return (
    <>
      <Picker
        label="Model"
        title="Model"
        className={inCard ? "setup-line" : undefined}
        keepsKeyboard={asChip}
        opener={
          <>
            {inCard && (empty ? <ModelsIcon /> : <MakerLogo provider={providerIn(value.model)} />)}
            <span className={empty ? "gist quiet" : "gist"}>
              {empty ? "No model connected" : (chosen?.name ?? modelName(value.model))}
            </span>
            {picks.saving ? (
              <span className="saving-choice" role="status">
                Saving…
              </span>
            ) : (
              chosen !== undefined && (
                <span className={inCard ? "from" : "from only-wide"}>{chosen.provider}</span>
              )
            )}
            {inCard && (asChip ? hasModes(chosen) : (chosen?.thinking.length ?? 0) > 1) && (
              <span className="from mode">{modeOf(value)}</span>
            )}
            {inCard ? <UnfoldMoreIcon /> : <ChevronIcon />}
          </>
        }
      >
        {empty ? (
          <div className="picker-empty">
            <span>No model providers connected yet.</span>
            <a href={MODELS_PATH} className="plain">
              Connect a model under Models
            </a>
          </div>
        ) : (
          <PlansRead>
            <Models {...picks} />
          </PlansRead>
        )}
        {asChip && hasModes(chosen) && (
          // Chrome gives a pressed button the focus, which would take the keyboard from the search field.
          <div className="picker-modes" onMouseDown={(event) => event.preventDefault()}>
            <Modes {...picks} chosen={chosen} as={Row} />
          </div>
        )}
      </Picker>
      {!asChip && <Modes {...picks} chosen={chosen} as={inCard ? Row : Menu} />}
    </>
  );
}

type Listed = PickRow & { choice: Choice };

function Models({ models, agents = NO_AGENTS, value, onChange }: Picks) {
  const close = useClosePicker();
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<string>();
  const [olderOpenFor, setOlderOpenFor] = useState<string>();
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
  const hasDirectory = providers.length > 1;
  const top = useMemo(
    () =>
      mainPicks({
        models,
        newestIds,
        value,
        recent,
        usage,
        fitChoice: (model, id) => fitToValue(model, id, value),
        includeSingle: hasDirectory,
      }),
    [models, newestIds, value, recent, usage, hasDirectory],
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
  const openProvider = (provider: string | undefined) => {
    setOnly(provider);
    setOlderOpenFor(undefined);
  };
  const shown = hasDirectory ? providers.find(({ provider }) => provider === only) : providers[0];
  const isShowingOlder =
    shown !== undefined &&
    shown.older.length > 0 &&
    (olderOpenFor === shown.provider || shown.older.some(({ info }) => info.model === value.model));
  const providerGroups = (
    target: (typeof providers)[number],
    exclude?: ReadonlySet<string>,
  ): Array<PickGroup<Listed>> => {
    const visibleNewest =
      exclude === undefined
        ? target.newest
        : target.newest.filter(({ info }) => !exclude.has(info.model));
    const makers = groupByMaker(visibleNewest, ({ info }) => info.model, usage.models);
    const head: PickGroup<Listed> = {
      key: target.provider,
      label: target.family,
      icon: <MakerLogo provider={target.provider} />,
      aside: <PlanLeft provider={target.provider} />,
      indented: true,
      rows: makers === undefined ? visibleNewest.map((model) => rowOf(model)) : [],
    };
    const makerSections: Array<PickGroup<Listed>> =
      makers === undefined
        ? []
        : makers.map(({ label, items }) => ({
            key: `${target.provider}:${label}`,
            label,
            subheading: true,
            indented: true,
            rows: items.map((model) => rowOf(model)),
          }));
    const olderGroup: Array<PickGroup<Listed>> =
      isShowingOlder && target.older.length > 0
        ? [
            {
              key: `${target.provider}:older`,
              label: "Older",
              aside:
                olderOpenFor === target.provider ? (
                  <button
                    type="button"
                    className="picker-fold"
                    onClick={() => setOlderOpenFor(undefined)}
                  >
                    Hide
                  </button>
                ) : undefined,
              indented: true,
              rows: target.older.map((one) => rowOf(one)),
            },
          ]
        : [];
    return [...(visibleNewest.length > 0 ? [head, ...makerSections] : []), ...olderGroup];
  };
  const topGroup: Array<PickGroup<Listed>> =
    top.length > 0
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
      : [];
  const groups = (): Array<PickGroup<Listed>> => {
    const scope = shown !== undefined && hasDirectory ? [shown] : providers;
    const ranked = rankedModels(scope, query);
    if (ranked !== undefined) {
      return [
        {
          rows: ranked.map((model) =>
            rowOf(model, shown !== undefined && hasDirectory ? undefined : model.providerLabel),
          ),
        },
      ];
    }
    if (!hasDirectory) {
      if (shown === undefined) {
        return [];
      }
      const topIds = new Set(top.map(({ choice }) => choice.model));
      return [...topGroup, ...providerGroups(shown, topIds)];
    }
    if (shown !== undefined) {
      return providerGroups(shown);
    }
    return topGroup;
  };
  const below = (() => {
    if (query !== "") {
      return undefined;
    }
    if (hasDirectory && shown === undefined) {
      return (
        <div className="picker-section" role="group" aria-label="Providers">
          <div className="picker-section-head">Providers</div>
          {providers.map(({ provider, family, newest }) => (
            <button
              key={provider}
              type="button"
              className="pick-row provider-row"
              onClick={() => openProvider(provider)}
            >
              <MakerLogo provider={provider} />
              <span className="gist">{family}</span>
              <span className="from">{newest.length}</span>
              <PlanLeft provider={provider} />
              <ChevronIcon />
            </button>
          ))}
        </div>
      );
    }
    if (shown !== undefined && shown.older.length > 0 && !isShowingOlder) {
      return (
        <div className="picker-section">
          <button
            type="button"
            className="picker-more"
            aria-expanded="false"
            onClick={() => setOlderOpenFor(shown.provider)}
          >
            <span>Older models ({shown.older.length})</span>
            <ChevronIcon />
          </button>
        </div>
      );
    }
    return undefined;
  })();
  return (
    <PickList
      search={shown !== undefined && hasDirectory ? `Search ${shown.family}` : "Search models"}
      query={query}
      onQuery={setQuery}
      groups={groups()}
      scrollKey={query === "" ? (only ?? "all") : `search:${only ?? "all"}`}
      value={value.model}
      onPick={({ choice }) => {
        if (choice.model !== value.model) {
          onChange(choice);
        }
        close();
      }}
      above={
        hasDirectory &&
        shown !== undefined &&
        query === "" && (
          <div ref={glideRow} className="picker-tabs" role="group" aria-label="Whose models">
            <button type="button" className="picker-back" onClick={() => openProvider(undefined)}>
              <BackIcon />
              <span>All</span>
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
                onClick={() => openProvider(provider === only ? undefined : provider)}
              >
                <MakerLogo provider={provider} />
                <span>{family}</span>
              </button>
            ))}
          </div>
        )
      }
      below={below}
      empty={
        shown !== undefined && hasDirectory && query !== "" ? (
          <div className="picker-empty">
            <span>No match in {shown.family}.</span>
            <button type="button" className="plain" onClick={() => openProvider(undefined)}>
              Search all providers
            </button>
          </div>
        ) : (
          "No model matches."
        )
      }
    />
  );
}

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
