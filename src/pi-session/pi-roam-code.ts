/** Stands in for Pi Roam's module of the same name, which finds its own files on disk. A Worker has none. */
export const PI_ROAM_CODE = {
  root: "/",
  plugins: "/",
  api: "/",
  web: "/",
  chord: "/",
  chordDocs: "/",
  durable: "/",
  ai: "/",
};

export function piRoamCodeAt(): typeof PI_ROAM_CODE {
  return PI_ROAM_CODE;
}
