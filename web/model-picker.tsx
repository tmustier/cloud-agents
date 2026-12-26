import { Dropdown, SearchableDropdown, SegmentedControl } from "@earendil-works/elanor-react";
import { listedProviders, rankedModels } from "pi-roam-plugins/providers/model-list.ts";
import type { ListedModel } from "pi-roam-plugins/providers/model-list.ts";
import { useMemo, useRef, useState } from "react";
import { modelName } from "../clients/pi-roam/model-name.ts";
import { ClaudeLimit } from "./claude-limit.tsx";
import { ChevronIcon } from "./icons.tsx";
import type { ModelOption } from "../src/protocol.ts";

export type Choice = { model: string; thinking: string };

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
  const below = LEVELS.slice(0, LEVELS.indexOf(level) + 1);
  return below.findLast((one) => model.thinking.includes(one)) ?? model.thinking[0] ?? level;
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
            onChange({ model: model.id, thinking: fittingLevel(model, value.thinking) });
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
              <ClaudeLimit />
              <SearchableDropdown.Empty>No model matches.</SearchableDropdown.Empty>
              <SearchableDropdown.List aria-label="Models">
                {ranked === undefined
                  ? groups.map((group) => (
                      <SearchableDropdown.Group key={group.provider}>
                        <SearchableDropdown.GroupLabel>
                          {group.providerLabel}
                        </SearchableDropdown.GroupLabel>
                        {group.models.map((model) => (
                          <ModelRow key={model.key} model={model} />
                        ))}
                      </SearchableDropdown.Group>
                    ))
                  : ranked.map((model) => <ModelRow key={model.key} model={model} />)}
              </SearchableDropdown.List>
            </SearchableDropdown.Popup>
          </SearchableDropdown.Positioner>
        </SearchableDropdown.Portal>
      </SearchableDropdown.Root>
      {levels.length > 1 && levelsInRow && (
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
      {levels.length > 1 && !levelsInRow && (
        <Dropdown.Root
          value={value.thinking}
          onValueChange={(next) => {
            if (next !== null && next !== value.thinking) {
              onChange({ ...value, thinking: next });
            }
          }}
        >
          <Dropdown.Trigger
            aria-label="Thinking level"
            variant="ghost"
            density="compact"
            className="pick level"
          >
            {SHORT.get(value.thinking) ?? value.thinking}
            <ChevronIcon />
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Positioner>
              <Dropdown.Popup>
                <Dropdown.List aria-label="Thinking level">
                  {levels.map((level) => (
                    <Dropdown.Item key={level} value={level}>
                      <Dropdown.ItemText>{level}</Dropdown.ItemText>
                      <Dropdown.ItemIndicator />
                    </Dropdown.Item>
                  ))}
                </Dropdown.List>
              </Dropdown.Popup>
            </Dropdown.Positioner>
          </Dropdown.Portal>
        </Dropdown.Root>
      )}
    </>
  );
}

function ModelRow({ model }: { model: ListedModel }) {
  return (
    <SearchableDropdown.Item value={model}>
      {model.info.name} <span className="quiet">{model.providerLabel}</span>
      <SearchableDropdown.ItemIndicator />
    </SearchableDropdown.Item>
  );
}

function rowsOf(models: ReadonlyArray<ModelOption>) {
  return [...Map.groupBy(models, (model) => model.provider)].map(([provider, own]) => ({
    provider,
    name: provider,
    providerName: provider,
    models: own.map((model) => ({
      model: model.id,
      name: model.name,
      reasoning: model.thinking.length > 1,
      contextWindow: model.contextWindow,
    })),
  }));
}
