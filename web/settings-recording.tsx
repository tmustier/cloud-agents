import { api } from "./api.ts";
import { useAction } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Group } from "./settings-part.tsx";
import { Choices } from "./usage-choices.tsx";
import { keepWorkspace, useWorkspace } from "./workspace.ts";

const SWITCH = [
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
] as const;

/** Turns on or off what `recorder.ts` keeps of how the page ran. */
export function RecordingSettings() {
  const workspace = useWorkspace();
  const { problem, run } = useAction();
  if (workspace === undefined) {
    return null;
  }
  const set = (isOn: boolean) =>
    void run(async () => {
      await api.setRecordsUse(isOn);
      keepWorkspace({ ...workspace, me: { ...workspace.me, recordsUse: isOn } });
    });
  return (
    <Group
      label="Record how the app runs"
      note="On all your devices. Your agents can read it for 30 days to find out why the app misbehaved: taps, the keyboard, slow moments and errors. Never what you write."
    >
      <div className="item-head">
        <span className="what">Record how the app runs</span>
        <Choices
          label="Record how the app runs"
          options={SWITCH}
          value={workspace.me.recordsUse === true ? "on" : "off"}
          onChange={(to) => set(to === "on")}
        />
      </div>
      <Notice problem={problem} />
    </Group>
  );
}
