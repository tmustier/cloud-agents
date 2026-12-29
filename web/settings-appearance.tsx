import { setAppearance, useAppearance } from "./color-scheme.ts";
import type { Appearance } from "./color-scheme.ts";
import { Group } from "./settings-part.tsx";
import { Choices } from "./usage-choices.tsx";

const APPEARANCES: ReadonlyArray<{ value: Appearance; label: string }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

export function AppearanceSettings() {
  return (
    <Group label="Appearance" note="Only on this device. System follows the device’s own setting.">
      <div className="item-head">
        <span className="what">Colours</span>
        <Choices
          label="Colours"
          options={APPEARANCES}
          value={useAppearance()}
          onChange={setAppearance}
        />
      </div>
    </Group>
  );
}
