import { ModelsIcon } from "./icons.tsx";
import { logoOf, providerLogoOf } from "./maker-logos.ts";

/** The logo of whoever made a model, or of whom you sign in to for one; a plain sign for one without. */
export function MakerLogo(of: { model: string } | { provider: string }) {
  const logo = "model" in of ? logoOf(of.model) : providerLogoOf(of.provider);
  return logo === undefined ? (
    <ModelsIcon />
  ) : (
    <svg viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true">
      <path d={logo} />
    </svg>
  );
}
