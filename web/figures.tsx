import { Button, Meter, Popover } from "@earendil-works/elanor-react";
import { costText, countText, percentText } from "./figure-text.ts";

/** How full the model's context is and what the agent has cost. */
export function Figures({
  context,
  size,
  cached,
  spent,
  onUsage,
}: {
  context: number | undefined;
  size: number | undefined;
  /** The share of the last prompt read from the cache. */
  cached: number | undefined;
  spent: number;
  onUsage: () => void;
}) {
  const share = context === undefined || size === undefined ? 0 : Math.min(context / size, 1);
  const semantic = share < 0.8 ? "neutral" : share < 0.95 ? "warning" : "negative";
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
        <span>
          {context === undefined ? "–" : countText(context)}
          {size !== undefined && `/${countText(size)}`}
        </span>
        <span className="only-wide">CH {rate}</span>
        <span>{costText(spent)}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={4}>
          <Popover.Popup>
            <dl className="detail">
              <dt>Context</dt>
              <dd>
                {context === undefined ? "–" : countText(context)}
                {size !== undefined && ` of ${countText(size)} tokens (${percent})`}
              </dd>
              <dt>Read from cache</dt>
              <dd>{rate}</dd>
              <dt>Cost so far</dt>
              <dd>{costText(spent)}</dd>
            </dl>
            <Popover.Close render={<Button hierarchy="secondary" />} onClick={onUsage}>
              By model and tool
            </Popover.Close>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
