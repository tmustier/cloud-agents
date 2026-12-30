import { IconButton, ImageGrid, ImageViewer } from "@earendil-works/elanor-react";
import type { ImageViewerItem } from "@earendil-works/elanor-react";
import { useState } from "react";
import type { ComponentProps, CSSProperties, MouseEvent } from "react";
import type { PictureSize } from "../src/picture-size.ts";
import { isIPhoneOrIPad } from "./home-screen.tsx";
import { ShareIcon } from "./icons.tsx";
import { glideRow } from "./row-glide.ts";
import { mediaNow, useMedia } from "./media.ts";
import { fetchFile, useSaving } from "./save-file.ts";

export type Shot = { src: string; alt: string; size?: PictureSize | undefined };

/** A picture in the viewer. `place` says which of several it is, where a number would not: "Before" or "After". */
type Viewed = ImageViewerItem & { place: string | undefined };

const viewer = ImageViewer.createHandle<Viewed>();

function Place() {
  const { picture, index, count } = ImageViewer.usePicture<Viewed>();
  return picture.place ?? `${index + 1} of ${count}`;
}

function SharePicture() {
  const { picture } = ImageViewer.usePicture<Viewed>();
  const { state, problem, save } = useSaving(() => fetchFile(picture.src, picture.alt));
  return (
    <IconButton
      hierarchy="tertiary"
      semantic={problem === undefined ? "neutral" : "negative"}
      aria-label={problem?.text ?? (state === "ready" ? "Press again to share" : "Share")}
      disabled={state === "reads"}
      onClick={save}
    >
      <ShareIcon />
    </IconButton>
  );
}

/** The one viewer that every picture in a chat opens in. */
export function PictureViewer() {
  return (
    <ImageViewer.Root handle={viewer}>
      <ImageViewer.Popup zoom={{}}>
        <ImageViewer.Picture />
        <ImageViewer.Count>{() => <Place />}</ImageViewer.Count>
        <ImageViewer.Actions>
          {isIPhoneOrIPad ? <SharePicture /> : <ImageViewer.Download />}
        </ImageViewer.Actions>
        <ImageViewer.Close />
        <ImageViewer.Previous />
        <ImageViewer.Next />
      </ImageViewer.Popup>
    </ImageViewer.Root>
  );
}

/**
 * Opens the pressed picture, with those beside it or all in the `[data-pictures]` around it to step through. An `img`
 * with `data-place` is named by that instead of counted.
 */
export function open(event: MouseEvent<HTMLButtonElement>): void {
  const pressed = event.currentTarget;
  const own = pressed.querySelector("img");
  const together = pressed.closest("[data-pictures]") ?? pressed.parentElement;
  const images = [...(together?.querySelectorAll("img") ?? [])];
  const pictures = images.map((image) => ({
    // One that is on its way has no address yet.
    src: image.src || (image.dataset["src"] ?? ""),
    alt: image.alt,
    filename: image.alt,
    place: image.dataset["place"],
    // Those further along may not have loaded; an agent's pictures are mostly of one size.
    width: image.naturalWidth || own?.naturalWidth || 1,
    height: image.naturalHeight || own?.naturalHeight || 1,
  }));
  viewer.open({ pictures, index: images.findIndex((image) => pressed.contains(image)) }, pressed);
}

/** An attachment thumbnail, from the same cache as the picture beside the message. */
export function ChipPicture({
  src,
  alt,
  onError,
}: {
  src: string;
  alt: string;
  onError?: () => void;
}) {
  const media = useMedia(src);
  return <img src={media?.url} data-src={src} alt={alt} draggable={false} onError={onError} />;
}

/** A picture that takes its room before it is there, and is drawn at once when the page has read it already. */
export function Picture({
  src,
  alt,
  size: told,
  onSize,
  style,
  ...rest
}: Omit<ComponentProps<"img">, "src" | "width" | "height" | "onLoad" | "onError"> & {
  src: string;
  alt: string;
  size?: PictureSize | undefined;
  onSize?: ((size: PictureSize) => void) | undefined;
}) {
  const media = useMedia(src);
  const [isDrawn, setDrawn] = useState(media?.size !== undefined);
  const size = told ?? media?.size;
  const room: (CSSProperties & { "--ratio": number; "--wide": string }) | undefined = size && {
    "--ratio": size.width / size.height,
    "--wide": `${size.width}px`,
  };
  return (
    <img
      src={media?.url}
      alt={alt}
      data-src={src}
      data-sized={size === undefined ? undefined : ""}
      data-awaited={isDrawn ? undefined : ""}
      width={size?.width}
      height={size?.height}
      decoding={media?.size === undefined ? "async" : "sync"}
      style={{ ...room, ...style }}
      onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
        setDrawn(true);
        onSize?.({ width: naturalWidth, height: naturalHeight });
      }}
      onError={() => setDrawn(true)}
      {...rest}
    />
  );
}

// agent-default (not a user rule): 2026-12-27 — taller than this for its width, as a phone's screen is, the grid would cut most of a picture off.
const TALL = 1.6;

const isTall = (size: PictureSize | undefined): boolean =>
  size !== undefined && size.height > TALL * size.width;

/** Pictures in a grid; in a row to push sideways, each whole, once one of several turns out tall. */
export function Pictures({ shots }: { shots: ReadonlyArray<Shot> }) {
  const [hasTall, setTall] = useState(false);
  const sizeOf = ({ src, size }: Shot) => size ?? mediaNow(src)?.size;
  if (shots.length > 1 && (hasTall || shots.map(sizeOf).some(isTall))) {
    return <PictureStrip shots={shots} tall />;
  }
  return shots.length === 0 ? null : (
    <ImageGrid.Root>
      {shots.map((shot) => (
        <ImageGrid.Item key={shot.src} aria-haspopup="dialog" onClick={open}>
          <InGrid
            shot={shot}
            size={sizeOf(shot)}
            onSize={(size) => {
              if (isTall(size)) {
                setTall(true);
              }
            }}
          />
        </ImageGrid.Item>
      ))}
    </ImageGrid.Root>
  );
}

function InGrid({
  shot: { src, alt },
  size,
  onSize,
}: {
  shot: Shot;
  size: PictureSize | undefined;
  onSize: (size: PictureSize) => void;
}) {
  const media = useMedia(src);
  if (media === undefined) {
    // ImageGrid.Image takes a missing src for an error, even with a read in progress.
    return (
      <img
        className="grid-wait"
        data-src={src}
        data-awaited=""
        alt={alt}
        width={size?.width}
        height={size?.height}
      />
    );
  }
  return (
    <ImageGrid.Image
      src={media.url}
      alt={alt}
      width={size?.width}
      height={size?.height}
      loading="lazy"
      onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) =>
        onSize({ width: naturalWidth, height: naturalHeight })
      }
    />
  );
}

/** Pictures the agent looked at while it worked: one low row, however many there are. */
export function PictureStrip({
  shots,
  tall = false,
}: {
  shots: ReadonlyArray<Shot>;
  tall?: boolean;
}) {
  return shots.length === 0 ? null : (
    <div ref={glideRow} className="strip" data-tall={tall ? "" : undefined}>
      {shots.map(({ src, alt, size }) => (
        <button key={src} type="button" aria-haspopup="dialog" onClick={open}>
          <Picture src={src} alt={alt} size={size} loading="lazy" />
        </button>
      ))}
    </div>
  );
}
