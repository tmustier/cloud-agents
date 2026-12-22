import { memo, useMemo } from "react";
import { parsePatch } from "../clients/pi-roam/patch-model.ts";

const SIGNS = { add: "+", remove: "−", same: "", hunk: "", note: "" };

export const Diff = memo(function Diff({ patch }: { patch: string }) {
  const { rows } = useMemo(() => parsePatch(patch), [patch]);
  return (
    <div className="diff">
      {rows.map((row, index) => (
        <div key={index} data-kind={row.kind}>
          <span className="number">{row.kind === "remove" ? row.old : row.new}</span>
          <span className="sign">{SIGNS[row.kind]}</span>
          <span className="line">{row.text}</span>
        </div>
      ))}
    </div>
  );
});
