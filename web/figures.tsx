import { Button, Meter, Popover } from "@earendil-works/elanor-react";
import { contextText, costText, countText, percentText, shareOf } from "./figure-text.ts";
import type { Measures } from "./figure-text.ts";

export type FigureValues = Measures & { onUsage: () => void };

const semanticOf = (share: number) =>
  share < 0.8 ? "neutral" : share < 0.95 ? "warning" : "negative";

function FigureList({ context, size, cached, spent }: FigureValues) {
  return (
    <dl className="detail">
      <dt>Context</dt>
      <dd>
        {context === undefined ? "–" : countText(context)}
        {size !== undefined &&
          ` of ${countText(size)} tokens (${percentText(shareOf({ context, size }))})`}
      </dd>
      <dt>Last request cached</dt>
      <dd>{percentText(cached)}</dd>
      <dt>Model cost</dt>
      <dd>{costText(spent)}</dd>
    </dl>
  );
}

/** The figures in words, as one button to all of them. */
export function FigureCard(values: FigureValues) {
  const { context, size, cached, spent, onUsage } = values;
  const share = shareOf(values);
  const facts = [
    [
      "Context",
      `${context === undefined ? "–" : countText(context)}${size === undefined ? "" : ` of ${countText(size)} tokens (${percentText(share)})`}`,
    ],
    ["Last request cached", percentText(cached)],
    ["Model cost", costText(spent)],
  ];
  return (
    <button
      type="button"
      className="gauge"
      aria-label={`Tokens and cost by model and tool. ${facts.map((fact) => fact.join(": ")).join(", ")}`}
      onClick={onUsage}
    >
      <Meter.Root aria-hidden className="meter" semantic={semanticOf(share)} value={share * 100}>
        <Meter.Track>
          <Meter.Indicator />
        </Meter.Track>
      </Meter.Root>
      {facts.map(([name, text]) => (
        <span key={name} className="fact">
          <span className="quiet">{name}</span>
          <span>{text}</span>
        </span>
      ))}
    </button>
  );
}

/** How full the model's context is and what the agent has cost. */
export function Figures(values: FigureValues) {
  const { cached, spent, onUsage } = values;
  const share = shareOf(values);
  const semantic = semanticOf(share);
  const percent = percentText(share);
  const rate = percentText(cached);
  return (
    <Popover.Root>
      <Popover.Trigger
        className="figures"
        aria-label={`Context ${percent} full, cost ${costText(spent)}`}
      >
        <Meter.Root aria-hidden className="meter only-wide" semantic={semantic} value={share * 100}>
          <Meter.Track>
            <Meter.Indicator />
          </Meter.Track>
        </Meter.Root>
        <span>{contextText(values)}</span>
        <span className="only-wide">{rate} cached</span>
        <span>{costText(spent)}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={4}>
          <Popover.Popup>
            <FigureList {...values} />
            <Popover.Close render={<Button hierarchy="secondary" />} onClick={onUsage}>
              By model and tool
            </Popover.Close>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
