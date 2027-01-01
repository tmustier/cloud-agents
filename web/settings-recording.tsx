import { answers } from "./answers.ts";
import { api } from "./api.ts";
import type { Workspace } from "./api.ts";
import { useAction } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { Group } from "./settings-part.tsx";
import { Choices } from "./usage-choices.tsx";

const SWITCH = [
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
] as const;

/** Turns on or off what `recorder.ts` keeps of how the page ran. */
export function RecordingSettings({ workspace }: { workspace: Workspace }) {
  const { problem, run, pending } = useAction();
  const set = (isOn: boolean) =>
    void run(async () => {
      const { on } = await api.setRecordsUse(isOn);
      answers.workspace.change((now) => ({ ...now, me: { ...now.me, recordsUse: on } }));
    });
  return (
    <Group
      label="Record app activity"
      note="Helps your agents fix and improve the app. Records taps, pages you open, slowdowns and errors on all your devices, never what you type. Deleted after 30 days."
    >
      <div className="item-head">
        <span className="what" role={pending ? "status" : undefined}>
          {pending ? "Saving recording choice…" : "Record app activity"}
        </span>
        <Choices
          disabled={pending}
          label="Record app activity"
          options={SWITCH}
          value={workspace.me.recordsUse === true ? "on" : "off"}
          onChange={(to) => set(to === "on")}
        />
      </div>
      <Notice problem={problem} />
    </Group>
  );
}
