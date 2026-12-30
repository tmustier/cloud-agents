import type { Action } from "@antithesishq/bombadil/browser";

export type Press = {
  label: string;
  where: string;
  address: string;
  observed: boolean;
  isMoot: boolean;
  plus?: { ariaExpanded: string | null };
};

export function isFingerPress(action: Action | null): boolean {
  return (
    action !== null &&
    typeof action === "object" &&
    "Custom" in action &&
    action.Custom.name === "FingerPress"
  );
}

export function resultOf(
  action: Action | null,
  press: Press | undefined,
  location: { href: string; pathname: string },
) {
  if (!isFingerPress(action) || press === undefined) {
    return null;
  }
  const { label, where, observed, address, isMoot, plus } = press;
  return {
    label,
    where,
    isHeard: observed || location.href !== address,
    isMoot,
    plusLedTo: plus !== undefined && plus.ariaExpanded !== "true" ? location.pathname : null,
  };
}
