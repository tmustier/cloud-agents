import { Button, Modal } from "@earendil-works/elanor-react";
import { useMemo } from "react";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { modelName } from "../clients/pi-roam/shared/model-name.ts";
import { sumOf } from "../src/usage.ts";
import type { AgentUsage } from "../src/usage.ts";
import type { Billed } from "../src/bills.ts";
import { contextWords, costText, countText, percentText } from "./figure-text.ts";
import type { Measures } from "./figure-text.ts";
import { answers } from "./answers.ts";
import { useAnswer } from "./hooks.ts";
import { Notice } from "./notice.tsx";
import { cachedShare, costBelow, sharesOf, tokensOf } from "./usage-model.ts";
import { StartingContextFigures } from "./starting-context.tsx";
import { Figures, UsageTable } from "./usage-table.tsx";

// agent-default (not a user rule): 2026-12-26 — a usual rough measure of English and code.
const CHARACTERS_PER_TOKEN = 4;

export function AgentUsageDialog({
  id,
  agents,
  measures,
  onClose,
}: {
  id: string;
  agents: ReadonlyArray<AgentRow>;
  measures: Omit<Measures, "spent">;
  onClose: () => void;
}) {
  const { value, problem } = useAnswer(answers.usageOf(id));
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
        <Modal.Viewport className="clear-of-edges">
          <Modal.Popup className="usage">
            <Modal.Title>Tokens and cost</Modal.Title>
            <Modal.Body className="usage-body">
              <Notice problem={problem} />
              <FactList title="Latest request" facts={measuredFacts(measures)} />
              {value === undefined && problem === undefined && <UsedCover />}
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

type Facts = ReadonlyArray<readonly [name: string, text: string]>;

const measuredFacts = ({ context, size, cached }: Omit<Measures, "spent">): Facts => [
  ["Context", contextWords({ context, size })],
  ["From cache", percentText(cached)],
];

function billedFacts({ cloudflare, github }: Billed): Facts {
  const below = (cloudflare?.below ?? 0) + (github?.below ?? 0);
  return [
    ...(cloudflare === undefined ? [] : [["Cloudflare", costText(cloudflare.own)] as const]),
    ...(github === undefined
      ? []
      : [
          [
            "GitHub",
            github.minutes > 0
              ? `${costText(github.own)}, ${countText(Math.round(github.minutes))} Actions minutes`
              : costText(github.own),
          ] as const,
        ]),
    ...(below !== 0 ? [["Agents it started", costText(below)] as const] : []),
  ];
}

function FactList({ title, facts }: { title: string; facts: Facts }) {
  return (
    <section>
      <h3>{title}</h3>
      <dl className="detail">
        {facts.map(([name, text]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

// agent-default (not a user rule): 2026-12-30 — how many facts stand in for what an agent used until it is read.
const COVER_FACTS = 5;

function UsedCover() {
  return (
    <section role="status" aria-label="Loading…">
      <h3>Models</h3>
      <dl className="detail" aria-hidden="true">
        {Array.from({ length: COVER_FACTS }, (_, index) => (
          <div key={index}>
            <dt>
              <span className="ghost" />
            </dt>
            <dd>
              <span className="ghost" />
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Used({ usage, family }: { usage: AgentUsage; family: number }) {
  const total = sumOf(usage.models);
  const requests = new Map(usage.models.map((one) => [one.model, one.requests]));
  const billed = billedFacts(usage.billed ?? {});
  return (
    <>
      <FactList
        title="Models"
        facts={[
          ["At API prices", costText(total.cost)],
          ...(family > 0 ? [["Agents it started, at API prices", costText(family)] as const] : []),
          ["Tokens", countText(tokensOf(total))],
          ["Cached, all requests", percentText(cachedShare(total))],
          ["Output", countText(total.output)],
        ]}
      />
      {billed.length > 0 && <FactList title="Billed" facts={billed} />}
      {usage.models.length > 0 && (
        <UsageTable
          title="Model"
          rows={sharesOf(usage.models, ({ model }) => model)}
          nameOf={modelName}
          requestsOf={(model) => requests.get(model) ?? 0}
        />
      )}
      {usage.start !== undefined && <StartingContextFigures start={usage.start} />}
      {usage.tools.length > 0 && (
        <Figures>
          <thead>
            <tr>
              <th scope="col">Tool</th>
              <th scope="col">Calls</th>
              <th scope="col">Output (approx.)</th>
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
        </Figures>
      )}
    </>
  );
}
