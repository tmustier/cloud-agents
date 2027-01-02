import { AsyncLocalStorage } from "node:async_hooks";

/** The object whose code runs, which tells nobody anything before what it rests on is stored. */
export const gate = new AsyncLocalStorage<{
  confirmed(): Promise<void> | undefined;
  /** Counts as waiting for something until the answer is called, which keeps it from being put to rest. */
  hold(isTimer?: boolean): () => void;
}>();
export const settled = () => gate.getStore()?.confirmed();
/** Has the object whose code runs wait for `work`. */
export const waiting = <T>(work: Promise<T>): Promise<T> => {
  const release = gate.getStore()?.hold();
  return release === undefined ? work : work.finally(release);
};
