import { Button, Modal } from "@earendil-works/elanor-react";
import { useCallback, useMemo } from "react";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { modelName } from "../clients/pi-roam/model-name.ts";
import { sumOf } from "../src/usage.ts";
import type { AgentUsage } from "../src/usage.ts";
import { Loading } from "./cloud.tsx";
import { api } from "./api.ts";
import { costText, countText, percentText } from "./figure-text.ts";
import { useRead } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { cachedShare, costBelow, sharesOf, tokensOf } from "./usage-model.ts";
import { UsageTable } from "./usage-table.tsx";

// agent-default (not a user rule): 2026-12-26 — a usual rough measure of English and code.
const CHARACTERS_PER_TOKEN = 4;

/** All an agent has used, by model and tool. */
export function AgentUsageDialog({
  id,
  agents,
  onClose,
}: {
  id: string;
  agents: ReadonlyArray<AgentRow>;
  onClose: () => void;
}) {
  const { value, problem } = useRead(useCallback(() => api.usageOf(id), [id]));
  const family = useMemo(() => costBelow(agents, id), [agents, id]);
  return (
    <Modal.Root
      defaultOpen
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          onClose();
        }
      }}
    >
      <Modal.Portal>
        <Modal.Backdrop />
        <Modal.Viewport>
          <Modal.Popup className="usage">
            <Modal.Title>Tokens and cost</Modal.Title>
            <Modal.Body>
              <Notice problem={problem} />
              {value === undefined && problem === undefined && <Loading />}
              {value !== undefined && <Used usage={value} family={family} />}
            </Modal.Body>
            <Modal.Actions>
              <Modal.Close render={<Button hierarchy="secondary" />}>Close</Modal.Close>
            </Modal.Actions>
          </Modal.Popup>
        </Modal.Viewport>
      </Modal.Portal>
    </Modal.Root>
  );
}

function Used({ usage, family }: { usage: AgentUsage; family: number }) {
  const total = sumOf(usage.models);
  const requests = new Map(usage.models.map((one) => [one.model, one.requests]));
  const below = family + (usage.cloudflare?.below ?? 0);
  const facts = [
    ...(usage.cloudflare === undefined
      ? [["Model cost", costText(total.cost)]]
      : [
          ["Models + Cloudflare", costText(total.cost + usage.cloudflare.own)],
          ["Models", costText(total.cost)],
          ["Cloudflare", costText(usage.cloudflare.own)],
        ]),
    ...(below > 0 ? [["Agents it started", costText(below)]] : []),
    ["Tokens", countText(tokensOf(total))],
    ["Cached over all requests", percentText(cachedShare(total))],
    ["Written", countText(total.output)],
  ];
  return (
    <>
      <dl className="detail">
        {facts.map(([name, text]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      {usage.models.length > 0 && (
        <UsageTable
          title="Model"
          rows={sharesOf(usage.models, ({ model }) => model, "cost")}
          nameOf={modelName}
          requestsOf={(model) => requests.get(model) ?? 0}
        />
      )}
      {usage.tools.length > 0 && (
        <table className="used">
          <thead>
            <tr>
              <th scope="col">Tool</th>
              <th scope="col">Calls</th>
              <th scope="col">Output, about</th>
            </tr>
          </thead>
          <tbody>
            {usage.tools
              .toSorted((a, b) => b.characters - a.characters)
              .map(({ name, calls, characters }) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  <td>{countText(calls)}</td>
                  <td>{countText(Math.ceil(characters / CHARACTERS_PER_TOKEN))} tokens</td>
                </tr>
              ))}
          </tbody>
        </table>
      )}
    </>
  );
}
