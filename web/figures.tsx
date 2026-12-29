import { Button, Meter, Popover } from "@earendil-works/elanor-react";
import { contextText, contextWords, costText, percentText, shareOf } from "./figure-text.ts";
import type { Measures } from "./figure-text.ts";
import { ChevronIcon } from "./icons.tsx";

export type FigureValues = Measures & { onUsage: () => void };

const semanticOf = (share: number) =>
  share < 0.8 ? "neutral" : share < 0.95 ? "warning" : "negative";

function FigureList({ context, size, cached, spent }: FigureValues) {
  return (
    <dl className="detail">
      <dt>Context</dt>
      <dd>{contextWords({ context, size })}</dd>
      <dt>Last request cached</dt>
      <dd>{percentText(cached)}</dd>
      <dt>At API prices</dt>
      <dd>{costText(spent)}</dd>
    </dl>
  );
}

/** How full the context is, as a row of a card that opens all of the figures. */
export function FigureRow(values: FigureValues) {
  const share = percentText(shareOf(values));
  return (
    <button type="button" className="item-head" onClick={values.onUsage}>
      <span className="what">Context and cost</span>
      <span className="value quiet">{share} full</span>
      <ChevronIcon />
    </button>
  );
}

/** How full the model's context is; a press says what the agent has used. */
export function Figures(values: FigureValues) {
  const { cached, onUsage } = values;
  const share = shareOf(values);
  const semantic = semanticOf(share);
  const percent = percentText(share);
  const rate = percentText(cached);
  return (
    <Popover.Root>
      <Popover.Trigger className="figures" aria-label={`Context ${percent} full`}>
        <Meter.Root aria-hidden className="meter" semantic={semantic} value={share * 100}>
          <Meter.Track>
            <Meter.Indicator />
          </Meter.Track>
        </Meter.Root>
        <span>{contextText(values)}</span>
        <span>{rate} cached</span>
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
