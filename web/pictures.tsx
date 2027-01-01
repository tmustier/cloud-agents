import { IconButton, ImageGrid, ImageViewer } from "@earendil-works/elanor-react";
import type { ImageViewerItem } from "@earendil-works/elanor-react";
import { useEffect, useRef, useState } from "react";
import type { ComponentProps, CSSProperties, MouseEvent } from "react";
import type { PictureSize } from "../src/picture-size.ts";
import { isIPhoneOrIPad } from "./home-screen.tsx";
import { ShareIcon } from "./icons.tsx";
import { glideRow } from "./row-glide.ts";
import { isWorkerImageUrl, mediaNow, thumbUrl, useHeld, useMedia, useVisible } from "./media.ts";
import type { Media, ThumbVariant } from "./media.ts";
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

/** The picture in the viewer, or one beside it that a swipe brings in. */
function Original({ item }: { item: Viewed }) {
  const media = useMedia(item.src, true);
  const thumbSrc = thumbUrl(item.src, "thumb");
  const stripSrc = thumbUrl(item.src, "strip");
  const placeholderSrc =
    media === undefined
      ? thumbSrc !== item.src && mediaNow(thumbSrc) !== undefined
        ? thumbSrc
        : stripSrc !== item.src && mediaNow(stripSrc) !== undefined
          ? stripSrc
          : undefined
      : undefined;
  useHeld(placeholderSrc ?? "", placeholderSrc !== undefined);
  const shown = media ?? (placeholderSrc === undefined ? undefined : mediaNow(placeholderSrc));
  return (
    <img
      src={shown?.url}
      alt={item.alt}
      draggable={false}
      data-awaited={shown === undefined ? "" : undefined}
      style={{ width: "100%", height: "100%", objectFit: "contain" }}
    />
  );
}

/** The one viewer that every picture in a chat opens in. */
export function PictureViewer() {
  return (
    <ImageViewer.Root handle={viewer}>
      <ImageViewer.Popup zoom={{}}>
        <ImageViewer.Picture<Viewed>
          renderItem={(item) => (isWorkerImageUrl(item.src) ? <Original item={item} /> : undefined)}
        />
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
    src: image.dataset["src"] ?? image.src,
    alt: image.alt,
    filename: image.alt,
    place: image.dataset["place"],
    // Those further along may not have loaded; an agent's pictures are mostly of one size.
    width: image.naturalWidth || Number(image.getAttribute("width")) || own?.naturalWidth || 1,
    height: image.naturalHeight || Number(image.getAttribute("height")) || own?.naturalHeight || 1,
  }));
  viewer.open({ pictures, index: images.findIndex((image) => pressed.contains(image)) }, pressed);
}

function useMissing(media: Media | null | undefined, onMissing: (() => void) | undefined): void {
  useEffect(() => {
    if (media === null) {
      onMissing?.();
    }
  }, [media, onMissing]);
}

/** Shares one original between thumbnails, the chat and a larger view. */
export function VisibleImage({
  src,
  alt,
  onMissing,
  ...props
}: Omit<ComponentProps<"img">, "ref" | "src"> & {
  src: string;
  alt: string;
  onMissing?: () => void;
}) {
  const box = useRef<HTMLImageElement>(null);
  const media = useMedia(src, useVisible(box));
  useMissing(media, onMissing);
  return (
    <img
      ref={box}
      src={media?.url}
      data-src={src}
      data-awaited={media === undefined ? "" : undefined}
      alt={alt}
      {...props}
    />
  );
}

/** A picture that takes its room before it is there, and is drawn at once when the page has read it already. */
export function Picture({
  src,
  alt,
  size: told,
  variant = "thumb",
  onSize,
  onMissing,
  style,
  ...rest
}: Omit<ComponentProps<"img">, "src" | "width" | "height" | "onLoad" | "onError"> & {
  src: string;
  alt: string;
  size?: PictureSize | undefined;
  variant?: ThumbVariant;
  onSize?: ((size: PictureSize) => void) | undefined;
  onMissing?: () => void;
}) {
  const box = useRef<HTMLImageElement>(null);
  const target = thumbUrl(src, variant);
  const loadSrc = mediaNow(src) !== undefined && mediaNow(target) === undefined ? src : target;
  const media = useMedia(loadSrc, useVisible(box));
  useMissing(media, onMissing);
  const [drawn, setDrawn] = useState<string>();
  const size = told ?? media?.size;
  const room: (CSSProperties & { "--ratio": number; "--wide": string }) | undefined = size && {
    "--ratio": size.width / size.height,
    "--wide": `${size.width}px`,
  };
  return (
    <img
      ref={box}
      src={media?.url}
      alt={alt}
      data-src={src}
      data-sized={size === undefined ? undefined : ""}
      data-awaited={
        media === null || (media !== undefined && (media.size !== undefined || drawn === src))
          ? undefined
          : ""
      }
      width={size?.width}
      height={size?.height}
      decoding={media?.size === undefined ? "async" : "sync"}
      style={{ ...room, ...style }}
      onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
        setDrawn(src);
        onSize?.({ width: naturalWidth, height: naturalHeight });
      }}
      onError={() => setDrawn(src)}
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
  const sizeOf = ({ src, size }: Shot) =>
    size ?? mediaNow(thumbUrl(src, "thumb"))?.size ?? mediaNow(src)?.size;
  if (shots.length > 1 && (hasTall || shots.map(sizeOf).some(isTall))) {
    return <PictureStrip shots={shots} tall />;
  }
  return shots.length === 0 ? null : (
    <ImageGrid.Root>
      {shots.map((shot) => (
        <InGrid
          key={shot.src}
          shot={shot}
          size={sizeOf(shot)}
          onSize={(size) => {
            if (isTall(size)) {
              setTall(true);
            }
          }}
        />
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
  const box = useRef<HTMLButtonElement>(null);
  const target = thumbUrl(src, "thumb");
  const loadSrc = mediaNow(src) !== undefined && mediaNow(target) === undefined ? src : target;
  const media = useMedia(loadSrc, useVisible(box));
  return (
    <ImageGrid.Item ref={box} aria-haspopup="dialog" onClick={open}>
      {media === undefined ? (
        // ImageGrid.Image takes a missing src for an error, even with a read in progress.
        <img
          className="grid-wait"
          data-src={src}
          data-awaited=""
          alt={alt}
          width={size?.width}
          height={size?.height}
        />
      ) : (
        <ImageGrid.Image
          src={media?.url}
          data-src={src}
          alt={alt}
          width={size?.width}
          height={size?.height}
          onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) =>
            onSize({ width: naturalWidth, height: naturalHeight })
          }
        />
      )}
    </ImageGrid.Item>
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
          <Picture src={src} alt={alt} size={size} variant="strip" loading="lazy" />
        </button>
      ))}
    </div>
  );
}
