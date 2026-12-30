import { vi } from "vite-plus/test";

export async function answerPage() {
  vi.resetModules();
  const items = new Map<string, string>();
  const storage = {
    refused: "",
    get length() {
      return items.size;
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem(key: string, value: string) {
      if (key === this.refused) {
        throw new DOMException("No room", "QuotaExceededError");
      }
      items.set(key, value);
    },
    removeItem: (key: string) => void items.delete(key),
  };
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("sessionStorage", storage);
  vi.stubGlobal("document", { querySelector: () => null, visibilityState: "visible" });
  const kept = await import("../web/kept.ts");
  kept.storedList();
  kept.noteSignedIn("ada");
  return { items, storage, kept };
}
