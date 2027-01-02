import { AccountTreeIcon } from "@earendil-works/elanor-icons-react/account-tree";

export function RowLine({
  parts,
  kind,
}: {
  parts: ReadonlyArray<string>;
  kind?: string | undefined;
}) {
  const said = parts.filter((part) => part !== "");
  return said.length === 0 ? null : (
    <span className="line" data-kind={kind}>
      {said.slice(0, -1).map((label) => (
        <span key={label} className="about">
          {label}{" "}
        </span>
      ))}
      <span>{said.at(-1)}</span>
    </span>
  );
}

export function StartedCount({ count }: { count: number }) {
  const words = `Started ${count} ${count === 1 ? "agent" : "agents"}`;
  return count === 0 ? null : (
    <span className="started-count" role="img" aria-label={words} title={words}>
      <AccountTreeIcon />
      {count}
    </span>
  );
}
