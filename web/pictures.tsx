import { ImageGrid, ImageViewer } from "@earendil-works/elanor-react";
import type { ImageViewerItem } from "@earendil-works/elanor-react";
import type { MouseEvent, VideoHTMLAttributes } from "react";

export type Shot = { src: string; alt: string };

/** A picture in the viewer. `place` says which of several it is, where a number would not: "Before" or "After". */
type Viewed = ImageViewerItem & { place: string | undefined };

const viewer = ImageViewer.createHandle<Viewed>();

function Place() {
  const { picture, index, count } = ImageViewer.usePicture<Viewed>();
  return picture.place ?? `${index + 1} of ${count}`;
}

/** The one viewer that every picture in a chat opens in. */
export function PictureViewer() {
  return (
    <ImageViewer.Root handle={viewer}>
      <ImageViewer.Popup zoom={{}}>
        <ImageViewer.Picture />
        <ImageViewer.Count>{() => <Place />}</ImageViewer.Count>
        <ImageViewer.Actions>
          <ImageViewer.Download />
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
    src: image.src,
    alt: image.alt,
    filename: image.alt,
    place: image.dataset["place"],
    // Those further along may not have loaded; an agent's pictures are mostly of one size.
    width: image.naturalWidth || own?.naturalWidth || 1,
    height: image.naturalHeight || own?.naturalHeight || 1,
  }));
  viewer.open({ pictures, index: images.findIndex((image) => pressed.contains(image)) }, pressed);
}

/** A recording, with its first frame to show before it plays. */
export function Recording({
  src,
  label,
  ...events
}: { src: string; label: string } & Pick<
  VideoHTMLAttributes<HTMLVideoElement>,
  "onPlay" | "onPause" | "onLoadedMetadata"
>) {
  return (
    <video
      // Safari on a phone draws nothing of a recording until it has played, unless it is asked for a time in it.
      src={`${src}#t=0.001`}
      className="recording"
      aria-label={label}
      controls
      muted
      playsInline
      preload="metadata"
      {...events}
    />
  );
}

export function Pictures({ shots }: { shots: ReadonlyArray<Shot> }) {
  return shots.length === 0 ? null : (
    <ImageGrid.Root>
      {shots.map(({ src, alt }) => (
        <ImageGrid.Item key={src} aria-haspopup="dialog" onClick={open}>
          <ImageGrid.Image src={src} alt={alt} loading="lazy" />
        </ImageGrid.Item>
      ))}
    </ImageGrid.Root>
  );
}

/** Pictures the agent looked at while it worked: one low row, however many there are. */
export function PictureStrip({ shots }: { shots: ReadonlyArray<Shot> }) {
  return shots.length === 0 ? null : (
    <div className="strip">
      {shots.map(({ src, alt }) => (
        <button key={src} type="button" aria-haspopup="dialog" onClick={open}>
          <img src={src} alt={alt} loading="lazy" />
        </button>
      ))}
    </div>
  );
}
