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

export const dayText = (day: string): string => dayName.format(Date.parse(day)).replace(",", "");

export type Measures = {
  context: number | undefined;
  size: number | undefined;
  cached: number | undefined;
  spent: number;
};

type Fill = Pick<Measures, "context" | "size">;

const SHORT = new Map([
  ["minimal", "min"],
  ["medium", "med"],
]);

export const shareOf = ({ context, size }: Fill): number =>
  context === undefined || size === undefined ? 0 : Math.min(context / size, 1);

export const contextText = ({ context, size }: Fill): string =>
  `${context === undefined ? "–" : countText(context)}${size === undefined ? "" : `/${countText(size)}`}`;

export const contextWords = ({ context, size }: Fill): string =>
  `${context === undefined ? "–" : countText(context)}${size === undefined ? "" : ` of ${countText(size)} tokens (${percentText(shareOf({ context, size }))})`}`;

export function figureLine(
  model: string,
  thinking: string,
  measures: Fill,
  speed = "standard",
): string {
  const level = thinking === "" || thinking === "off" ? "" : ` ${SHORT.get(thinking) ?? thinking}`;
  return `${contextText(measures)} · ${model.replace(/^Claude /, "")}${level}${speed === "standard" ? "" : ` · ${speed}`}`;
}
