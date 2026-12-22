import { Meter, Popover } from "@earendil-works/elanor-react";

const count = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

const cost = (spent: number) => (spent > 0 && spent < 0.005 ? "<$0.01" : dollars.format(spent));

/** How full the model's context is and what the agent has cost. */
export function Figures({
  context,
  size,
  cached,
  spent,
}: {
  context: number | undefined;
  size: number | undefined;
  /** The share of the last prompt read from the cache. */
  cached: number | undefined;
  spent: number;
}) {
  const share = context === undefined || size === undefined ? 0 : Math.min(context / size, 1);
  const semantic = share < 0.8 ? "neutral" : share < 0.95 ? "warning" : "negative";
  const percent = `${share > 0 && share < 0.01 ? "<1" : Math.round(share * 100)}%`;
  const rate = cached === undefined ? "–" : `${Math.round(cached * 100)}%`;
  return (
    <Popover.Root>
      <Popover.Trigger
        className="figures"
        aria-label={`Context ${percent} full, cost ${cost(spent)}`}
      >
        <Meter.Root aria-hidden className="meter only-wide" semantic={semantic} value={share * 100}>
          <Meter.Track>
            <Meter.Indicator />
          </Meter.Track>
        </Meter.Root>
        <span>
          {context === undefined ? "–" : count.format(context)}
          {size !== undefined && `/${count.format(size)}`}
        </span>
        <span className="only-wide">CH {rate}</span>
        <span>{cost(spent)}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={4}>
          <Popover.Popup>
            <dl className="detail">
              <dt>Context</dt>
              <dd>
                {context === undefined ? "–" : count.format(context)}
                {size !== undefined && ` of ${count.format(size)} tokens (${percent})`}
              </dd>
              <dt>Read from cache</dt>
              <dd>{rate}</dd>
              <dt>Cost so far</dt>
              <dd>{cost(spent)}</dd>
            </dl>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
