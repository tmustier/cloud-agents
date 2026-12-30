import { Buffer } from "node:buffer";

declare const GUEST_SKILLS: { sha256: string; size: number; base64: string };
const archive = typeof GUEST_SKILLS === "object" ? GUEST_SKILLS : undefined;
export const SKILLS_SHA256 = archive?.sha256 ?? "";
export const SKILLS_SIZE = archive?.size ?? 0;

export function skillsArchive(): Response {
  if (!archive) {
    throw new Error("Skills are not bundled in this development build");
  }
  return new Response(Buffer.from(archive.base64, "base64"));
}
