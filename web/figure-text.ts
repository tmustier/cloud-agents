const count = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const dayName = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

export const countText = (value: number): string => count.format(value);

export const costText = (spent: number): string =>
  spent > 0 && spent < 0.005 ? "<$0.01" : dollars.format(spent);

export const percentText = (share: number | undefined): string =>
  share === undefined ? "–" : `${share > 0 && share < 0.01 ? "<1" : Math.round(share * 100)}%`;

/** `2026-12-25` as Fri 25 Dec. */
export const dayText = (day: string): string => dayName.format(Date.parse(day)).replace(",", "");
