import { Chip } from "@earendil-works/elanor-react";
import { AttachFileIcon } from "@earendil-works/elanor-icons-react/attach-file";
import { useState } from "react";
import type { MouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { fileUrl } from "./api.ts";
import { isPicture } from "./draft.ts";
import type { FileChip } from "./draft.ts";
import { open } from "./pictures.tsx";
import { localUrl, retryUpload, useUploads } from "./uploads.ts";

// The editor selects a chip that is pressed, and a mouse takes the focus from it, which closes a phone's keyboard.
const ownPress = {
  onPointerDown: (event: ReactPointerEvent) => event.stopPropagation(),
  onMouseDown: (event: MouseEvent) => event.preventDefault(),
};

/** A file in a message box, where it stands in the text. */
export function FileChipView({
  chip,
  to,
  onRemove,
}: {
  chip: FileChip;
  /** Another member's agent it is for. */
  to: string | undefined;
  onRemove: () => void;
}) {
  const upload = useUploads().get(chip.id);
  const [isUnseen, setUnseen] = useState(false);
  const { label, file } = chip;
  const src = isPicture(chip)
    ? (localUrl(chip.id) ?? (file === undefined ? undefined : fileUrl(file.id, to)))
    : undefined;
  const shows = src !== undefined && !isUnseen;
  const isGoing = file === undefined && upload?.state === "going";
  const hasFailed = file === undefined && upload?.state === "failed";
  const isGone = file === undefined && upload === undefined;
  return (
    <Chip.Root
      className="file-chip"
      variant="soft"
      semantic={hasFailed || isGone ? "negative" : "neutral"}
      title={label}
    >
      {shows ? (
        <button
          type="button"
          className="chip-picture"
          aria-label={`View ${label}`}
          aria-haspopup="dialog"
          {...ownPress}
          onClick={(event) => {
            event.stopPropagation();
            open(event);
          }}
        >
          <img src={src} alt={label} draggable={false} onError={() => setUnseen(true)} />
        </button>
      ) : (
        <Chip.Icon>
          <AttachFileIcon />
        </Chip.Icon>
      )}
      {isGone ? (
        <Chip.Label>Not uploaded</Chip.Label>
      ) : (
        !(shows && hasFailed) && <Chip.Label>{shows ? "Photo" : label}</Chip.Label>
      )}
      {hasFailed && (
        <button
          type="button"
          className="chip-retry"
          aria-label={`Retry ${label}`}
          {...ownPress}
          onClick={(event) => {
            event.stopPropagation();
            retryUpload(chip.id);
          }}
        >
          Retry
        </button>
      )}
      {isGoing && (
        <Chip.Progress
          value={upload.share === undefined ? null : upload.share * 100}
          aria-label={`Uploading ${label}`}
        />
      )}
      <Chip.Remove
        aria-label={`Remove ${label}`}
        {...ownPress}
        onClick={(event) => {
          event.stopPropagation();
          onRemove();
        }}
      />
    </Chip.Root>
  );
}
