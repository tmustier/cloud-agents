// Pi Roam ships its built-in plugins as TypeScript source and exports only their contracts.
// vite.config.ts resolves `pi-roam-plugins/*` to those sources; these are the parts a session's host serves.

declare module "pi-roam-plugins/*" {
  import type { FacetHost, FacetSelf, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";

  type Serve = (host: FacetHost<PiRoamPrincipal>) => void;
  export const serveStart: Serve;
  export const serveSettings: Serve;
  export const serveReporter: Serve;
  export const serveAgentConversation: Serve;
  export const serveSessionControl: Serve;
  export const serveNaming: Serve;
  export const serveShownThings: Serve;
  export const serveExpansion: Serve;
  export const serveMentions: Serve;

  type Expand = (self: FacetSelf) => void;
  export const fileMentionWorker: Expand;
  export const partyExpander: Expand;
  export const sessionMentionWorker: Expand;
  export const workspaceExpander: Expand;
}

declare module "pi-durable-image" {
  /** A PNG's, JPEG's, GIF's or WebP's size, read from its header. */
  export function imageDimensions(
    bytes: Uint8Array,
    mimeType: string,
  ): { width: number; height: number } | undefined;
}
