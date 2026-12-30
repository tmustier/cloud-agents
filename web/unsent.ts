/**
 * What was written and the Worker does not have yet: drafts and messages on their way. It stays on the device, so that
 * it outlives an app the phone ends while there is no connection, and goes as soon as the Worker has it. A sign-out
 * leaves it to the tab.
 */
const PREFIX = "unsent/";
/** Under which `kept.ts` has the chats, which can be read again. */
const SPARE = "kept/chat/";

/** Every name `storage` has something under. */
export function namesIn(storage: Storage): Array<string> {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? "");
}

export const isUnsent = (name: string): boolean => name.startsWith(PREFIX);

export function putUnsent(name: string, value: unknown): void {
  putUnsentJson(name, JSON.stringify(value));
}

/** Like `putUnsent`, when the tab already encoded the value for its own copy. */
export function putUnsentJson(name: string, json: string): void {
  try {
    localStorage.setItem(PREFIX + name, json);
  } catch {
    for (const spare of namesIn(localStorage).filter((one) => one.startsWith(SPARE))) {
      localStorage.removeItem(spare);
    }
    try {
      localStorage.setItem(PREFIX + name, json);
    } catch {
      sessionStorage.setItem(PREFIX + name, json);
    }
  }
}

export function dropUnsent(name: string): void {
  localStorage.removeItem(PREFIX + name);
  sessionStorage.removeItem(PREFIX + name);
}

export const hasUnsent = (name: string): boolean =>
  (localStorage.getItem(PREFIX + name) ?? sessionStorage.getItem(PREFIX + name)) !== null;

/** What was put under names that start with `kind`, by the rest of the name. */
export function unsentOf<T>(kind: string): Map<string, T> {
  const found = new Map<string, T>();
  for (const storage of [sessionStorage, localStorage]) {
    for (const name of namesIn(storage)) {
      const json = name.startsWith(PREFIX + kind) ? storage.getItem(name) : null;
      if (json !== null) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only `putUnsent` writes these names.
        found.set(name.slice(PREFIX.length + kind.length), JSON.parse(json) as T);
      }
    }
  }
  return found;
}

/** Takes it all off the device, for when the person is signed out. This tab still has it, to send once they are back. */
export function leaveUnsentToTab(): void {
  for (const name of namesIn(localStorage).filter(isUnsent)) {
    sessionStorage.setItem(name, localStorage.getItem(name) ?? "");
    localStorage.removeItem(name);
  }
}
