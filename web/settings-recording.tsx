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
      label="Record how the app runs"
      note="On all your devices. Your agents can read it for 30 days, to find out why the app misbehaved and to fit it to how you use it: what you press and where you go, the keyboard, slow moments and errors. Never what you write."
    >
      <div className="item-head">
        <span className="what" role={pending ? "status" : undefined}>
          {pending ? "Saving recording choice…" : "Record how the app runs"}
        </span>
        <Choices
          disabled={pending}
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
