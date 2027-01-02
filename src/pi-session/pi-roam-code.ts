// Replaces Pi Roam's module of the same name, which reads its own files from disk. A Worker has no disk.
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
