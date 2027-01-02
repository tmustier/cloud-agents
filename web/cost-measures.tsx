import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import type { CostKpis } from "../src/cost-alert.ts";
import { costText, countText } from "./figure-text.ts";
import { Group, Item } from "./settings-part.tsx";

const dayName = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

export function CostMeasures({
  measures,
  agents,
}: {
  measures: CostKpis;
  agents: ReadonlyArray<AgentRow>;
}) {
  const { pace, perHour, usualPerHour, agentHours, idle, idleUsd, storage } = measures;
  const on = dayName.format(Date.parse(measures.day));
  const nameOf = (id: string) => agents.find((agent) => agent.id === id)?.name ?? "An agent";
  const top = idle[0];
  return (
    <Group title="Cloudflare" note={`Daily figures are for ${on}, at list price.`}>
      <Item
        name="Projected this month"
        detail={`Budget ${costText(pace.budget)}`}
        value={costText(pace.projected)}
        isUsedUp={pace.projected >= pace.budget}
      />
      <Item
        name="Per agent-hour"
        detail={
          perHour === undefined
            ? "No agent worked"
            : `${countText(agentHours)} hours${usualPerHour === undefined ? "" : `, usually ${costText(usualPerHour)}`}`
        }
        value={perHour === undefined ? "–" : costText(perHour)}
      />
      <Item
        name="Idle sandboxes"
        detail={
          top === undefined
            ? "None"
            : idle.length === 1
              ? nameOf(top.agentId)
              : `Mostly ${nameOf(top.agentId)}`
        }
        value={costText(idleUsd)}
      />
      <Item
        name="Storage growth"
        detail={`${storage.gb >= 0 ? "+" : ""}${countText(Math.round(storage.gb))} GB in ${storage.days} days`}
        value={`${storage.monthly >= 0 ? "+" : ""}${costText(storage.monthly)}/mo`}
      />
    </Group>
  );
}
