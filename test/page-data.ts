export function storage() {
  const data = new Map<string, string>();
  return {
    full: false,
    clear: () => data.clear(),
    get length() {
      return data.size;
    },
    getItem: (name: string) => data.get(name) ?? null,
    key: (i: number) => [...data.keys()][i] ?? null,
    setItem(name: string, value: string) {
      if (this.full) {
        throw new DOMException("full", "QuotaExceededError");
      }
      data.set(name, value);
    },
    removeItem: (name: string) => data.delete(name),
  };
}
