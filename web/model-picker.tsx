import { Dropdown, SearchableDropdown, SegmentedControl } from "@earendil-works/elanor-react";
import { listedProviders, rankedModels } from "pi-roam-plugins/providers/model-list.ts";
import type { ListedModel } from "pi-roam-plugins/providers/model-list.ts";
import { useMemo, useRef, useState } from "react";
import { modelName } from "../clients/pi-roam/model-name.ts";
import { FAMILIES, providerIn } from "./model-families.ts";
import { PlanLeft, PlansRead } from "./plan-limits.tsx";
import { ChevronIcon } from "./icons.tsx";
import type { ModelOption, Speed } from "../src/protocol.ts";

export type Choice = { model: string; thinking: string; speed: Speed };

export function fittingSpeed(model: ModelOption | undefined, speed: string | undefined): Speed {
  return model?.speeds?.find((one) => one === speed) ?? "standard";
}

const SHORT = new Map([
  ["minimal", "min"],
  ["medium", "med"],
]);
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** `level`, or the nearest one below it that `model` takes. */
export function fittingLevel(model: ModelOption | undefined, level: string): string {
  if (model === undefined || model.thinking.includes(level)) {
    return level;
  }
  const below = LEVELS.slice(0, LEVELS.indexOf(level === "persistent" ? "medium" : level) + 1);
  return below.findLast((one) => model.thinking.includes(one)) ?? model.thinking[0] ?? level;
}

/** The providers of `models`, in the order the list of models has them. */
export function providersOf(
  models: ReadonlyArray<ModelOption>,
): Array<{ provider: string; label: string }> {
  return listedProviders(rowsOf(models)).map(({ provider, providerLabel }) => ({
    provider,
    label: FAMILIES.get(provider) ?? providerLabel,
  }));
}

/** Pi's pickers of a model and its thinking level. */
export function ModelPicker({
  models,
  value,
  onChange,
  levelsInRow = false,
}: {
  models: ReadonlyArray<ModelOption>;
  value: Choice;
  onChange: (choice: Choice) => void;
  /** Shows every thinking level, one press away, where there is room for them. */
  levelsInRow?: boolean;
}) {
  const [query, setQuery] = useState("");
  const popup = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => listedProviders(rowsOf(models)), [models]);
  const all = useMemo(() => groups.flatMap((group) => group.models), [groups]);
  const ranked = useMemo(() => rankedModels(groups, query), [groups, query]);
  const chosen = models.find((model) => model.id === value.model);
  const levels = chosen?.thinking ?? [];
  const speeds = chosen?.speeds ?? [];
  const showRow = levelsInRow && !levels.includes("persistent");
  return (
    <>
      <SearchableDropdown.Root
        items={all}
        filteredItems={ranked ?? all}
        value={all.find((model) => model.info.model === value.model) ?? null}
        itemToStringLabel={(model: ListedModel) => model.info.name}
        autoHighlight
        onInputValueChange={setQuery}
        onValueChange={(next: ListedModel | null) => {
          const model = models.find((one) => one.id === next?.info.model);
          if (model !== undefined && model.id !== value.model) {
            onChange({
              model: model.id,
              thinking: fittingLevel(model, value.thinking),
              speed: fittingSpeed(model, value.speed),
            });
          }
        }}
      >
        <SearchableDropdown.Trigger
          aria-label="Model"
          variant="ghost"
          density="compact"
          className="pick"
        >
          <span className="gist">{chosen?.name ?? modelName(value.model)}</span>
          <ChevronIcon />
        </SearchableDropdown.Trigger>
        <SearchableDropdown.Portal>
          <SearchableDropdown.Positioner>
            <SearchableDropdown.Popup
              ref={popup}
              aria-label="Choose a model"
              // A focused search raises a phone's keyboard over the list.
              initialFocus={window.matchMedia("(pointer: coarse)").matches ? popup : undefined}
            >
              <SearchableDropdown.InputGroup>
                <SearchableDropdown.Input aria-label="Search models" placeholder="Search models" />
              </SearchableDropdown.InputGroup>
              <SearchableDropdown.Empty>No model matches.</SearchableDropdown.Empty>
              <PlansRead>
                <SearchableDropdown.List aria-label="Models">
                  {ranked === undefined
                    ? groups.map((group) => (
                        <SearchableDropdown.Group key={group.provider}>
                          <SearchableDropdown.GroupLabel>
                            {FAMILIES.get(group.provider) ?? group.providerLabel}
                            <PlanLeft provider={group.provider} />
                          </SearchableDropdown.GroupLabel>
                          {group.models.map((model) => (
                            <ModelRow key={model.key} model={model} />
                          ))}
                        </SearchableDropdown.Group>
                      ))
                    : ranked.map((model) => (
                        <ModelRow key={model.key} model={model} isAmongOthers />
                      ))}
                </SearchableDropdown.List>
              </PlansRead>
            </SearchableDropdown.Popup>
          </SearchableDropdown.Positioner>
        </SearchableDropdown.Portal>
      </SearchableDropdown.Root>
      {levels.length > 1 && showRow && (
        <SegmentedControl.Root
          aria-label="Thinking level"
          className="levels"
          value={[value.thinking]}
          onValueChange={([next]) => {
            if (next !== undefined && next !== value.thinking) {
              onChange({ ...value, thinking: next });
            }
          }}
        >
          {levels.map((level) => (
            <SegmentedControl.Item key={level} value={level}>
              {SHORT.get(level) ?? level}
            </SegmentedControl.Item>
          ))}
        </SegmentedControl.Root>
      )}
      {levels.length > 1 && !showRow && (
        <ModePicker
          label="Thinking level"
          options={levels}
          value={value.thinking}
          choose={(thinking) => onChange({ ...value, thinking })}
        />
      )}
      {speeds.length > 1 && (
        <ModePicker
          label="Speed"
          options={speeds}
          value={value.speed}
          choose={(speed) => onChange({ ...value, speed })}
        />
      )}
    </>
  );
}

function ModePicker<T extends string>({
  label,
  options,
  value,
  choose,
}: {
  label: string;
  options: ReadonlyArray<T>;
  value: T;
  choose: (next: T) => void;
}) {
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
        {SHORT.get(value) ?? value}
        <ChevronIcon />
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Positioner>
          <Dropdown.Popup>
            <Dropdown.List aria-label={label}>
              {options.map((option) => (
                <Dropdown.Item key={option} value={option}>
                  <Dropdown.ItemText>{option}</Dropdown.ItemText>
                  {option === "persistent" && <span className="quiet">Uses more quota</span>}
                  <Dropdown.ItemIndicator />
                </Dropdown.Item>
              ))}
            </Dropdown.List>
          </Dropdown.Popup>
        </Dropdown.Positioner>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

/** `isAmongOthers` says whose the model is, where no heading does. */
function ModelRow({
  model,
  isAmongOthers = false,
}: {
  model: ListedModel;
  isAmongOthers?: boolean;
}) {
  return (
    <SearchableDropdown.Item value={model}>
      {model.info.name} {isAmongOthers && <span className="quiet">{model.providerLabel}</span>}
      <SearchableDropdown.ItemIndicator />
    </SearchableDropdown.Item>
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
