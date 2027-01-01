import { AsyncLocalStorage } from "node:async_hooks";

/** The object whose code runs, which tells nobody anything before what it rests on is stored. */
export const gate = new AsyncLocalStorage<{ confirmed(): Promise<void> | undefined }>();
export const settled = () => gate.getStore()?.confirmed();
