import { VisibilityIcon } from "@earendil-works/elanor-icons-react/visibility";
import { Chip } from "@earendil-works/elanor-react";
import { watchLabel } from "../clients/pi-roam/watch-label.ts";

/** What wakes the agent on GitHub. */
export function WatchChips({
  watches,
  disabled,
  onStop,
}: {
  watches: ReadonlyArray<string>;
  disabled: boolean;
  onStop: (url: string) => void;
}) {
  if (watches.length === 0) {
    return null;
  }
  return (
    <div className="watches">
      {watches.map((url) => (
        <Chip.Root key={url}>
          <Chip.Icon>
            <VisibilityIcon />
          </Chip.Icon>
          <Chip.Label>
            <a href={url} target="_blank" rel="noreferrer" title={url}>
              Watching {watchLabel(url)}
            </a>
          </Chip.Label>
          <Chip.Remove
            aria-label={`Stop watching ${watchLabel(url)}`}
            disabled={disabled}
            onClick={() => onStop(url)}
          />
        </Chip.Root>
      ))}
    </div>
  );
}
