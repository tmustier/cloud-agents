import { describe, expect, it } from "vite-plus/test";
import { archiveSize, profileArchive } from "../src/profile-archive";

const key = "ab".repeat(32);
const bytes = new Uint8Array(2_100_000).fill(42);
const seal = async (salt = "save-1") => {
  const stream = await profileArchive(
    "encrypt",
    key,
    "owner",
    "profile",
    salt,
    archiveSize(bytes.length),
    new Blob([bytes]).stream(),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
};
async function open(
  data: Uint8Array<ArrayBuffer>,
  options: { secret?: string; owner?: string; profile?: string; salt?: string } = {},
) {
  const { secret = key, owner = "owner", profile = "profile", salt = "save-1" } = options;
  const stream = await profileArchive(
    "decrypt",
    secret,
    owner,
    profile,
    salt,
    data.length,
    new Blob([data]).stream(),
  );
  return Buffer.from(await new Response(stream).arrayBuffer());
}

describe("profile archive encryption", () => {
  it("round trips a multi-frame save, different for each upload", async () => {
    const data = await seal();
    expect(data.length).toBe(archiveSize(bytes.length));
    expect(Buffer.from(data).includes(bytes.slice(0, 64))).toBe(false);
    expect(Buffer.from(data).equals(await seal("save-2"))).toBe(false);
    expect((await open(data)).equals(bytes)).toBe(true);
  });
  it("rejects missing or wrong keys, cross-profile reads, altered frames and truncation", async () => {
    const data = await seal();
    await expect(open(data, { secret: "" })).rejects.toThrow("PROFILE_KEY");
    for (const options of [
      { secret: "cd".repeat(32) },
      { owner: "other" },
      { profile: "other" },
      { salt: "save-2" },
    ]) {
      await expect(open(data, options)).rejects.toThrow();
    }
    await expect(open(data.slice(0, archiveSize(1024 * 1024)))).rejects.toThrow();
    data.fill(0, 1_200_000, 1_200_100);
    await expect(open(data)).rejects.toThrow();
  });
});
