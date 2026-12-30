const count = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const percent = new Intl.NumberFormat("en", { style: "percent" });
const dayName = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

export const countText = (value: number): string => count.format(value);

export const costText = (spent: number): string =>
  spent !== 0 && Math.abs(spent) < 0.005
    ? spent < 0
      ? ">-$0.01"
      : "<$0.01"
    : dollars.format(spent);

export const percentText = (share: number | undefined): string =>
  share === undefined ? "–" : share > 0 && share < 0.01 ? "<1%" : percent.format(share);

/** `2026-12-25` as Fri 25 Dec. */
export const dayText = (day: string): string => dayName.format(Date.parse(day)).replace(",", "");

export type Measures = {
  context: number | undefined;
  size: number | undefined;
  /** The share of the last prompt read from the cache. */
  cached: number | undefined;
  /** In dollars, at the prices of the provider's API. */
  spent: number;
};

type Fill = Pick<Measures, "context" | "size">;

const SHORT = new Map([
  ["minimal", "min"],
  ["medium", "med"],
]);

/** How full the context is, 0 to 1. */
export const shareOf = ({ context, size }: Fill): number =>
  context === undefined || size === undefined ? 0 : Math.min(context / size, 1);

export const contextText = ({ context, size }: Fill): string =>
  `${context === undefined ? "–" : countText(context)}${size === undefined ? "" : `/${countText(size)}`}`;

/** `84K of 1M tokens (8%)` */
export const contextWords = ({ context, size }: Fill): string =>
  `${context === undefined ? "–" : countText(context)}${size === undefined ? "" : ` of ${countText(size)} tokens (${percentText(shareOf({ context, size }))})`}`;

/** How full the context is, the agent's model and thinking level, on one line that may be cut short. */
export function figureLine(
  model: string,
  thinking: string,
  measures: Fill,
  speed = "standard",
): string {
  const level = thinking === "" || thinking === "off" ? "" : ` ${SHORT.get(thinking) ?? thinking}`;
  return `${contextText(measures)} · ${model.replace(/^Claude /, "")}${level}${speed === "standard" ? "" : ` · ${speed}`}`;
}
