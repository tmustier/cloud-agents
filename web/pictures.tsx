import { ImageGrid, ImageViewer } from "@earendil-works/elanor-react";
import type { MouseEvent } from "react";

export type Shot = { src: string; alt: string };

const viewer = ImageViewer.createHandle();

/** The one viewer that every picture in a chat opens in. */
export function PictureViewer() {
  return (
    <ImageViewer.Root handle={viewer}>
      <ImageViewer.Popup zoom={{}}>
        <ImageViewer.Picture />
        <ImageViewer.Count />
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

function open(event: MouseEvent<HTMLButtonElement>): void {
  const pressed = event.currentTarget;
  const own = pressed.querySelector("img");
  const images = [...(pressed.parentElement?.querySelectorAll("img") ?? [])];
  const pictures = images.map((image) => ({
    src: image.src,
    alt: image.alt,
    filename: image.alt,
    // Those further along may not have loaded; an agent's pictures are mostly of one size.
    width: image.naturalWidth || own?.naturalWidth || 1,
    height: image.naturalHeight || own?.naturalHeight || 1,
  }));
  viewer.open({ pictures, index: images.findIndex((image) => pressed.contains(image)) }, pressed);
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
