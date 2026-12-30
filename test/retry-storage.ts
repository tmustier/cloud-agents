export function kv() {
  const kept = new Map<string, unknown>();
  return {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as the storage it stands in for
    get: <T>(key: string) => kept.get(key) as T | undefined,
    put: (key: string, value: unknown) => void kept.set(key, value),
    delete: (key: string) => kept.delete(key),
  };
}
