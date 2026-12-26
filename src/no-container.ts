/** Stands in for the container of an object that was given none: it never runs, and says why it can't start. */
export class NoContainer implements Container {
  readonly running = false;
  readonly images = {};

  start(): never {
    throw noSandboxes();
  }

  getTcpPort(): never {
    throw noSandboxes();
  }

  signal(): void {}

  async monitor(): Promise<void> {}

  async destroy(): Promise<void> {}

  async setInactivityTimeout(): Promise<void> {}

  async inspect(): Promise<null> {
    return null;
  }

  async interceptOutboundHttp(): Promise<never> {
    throw noSandboxes();
  }

  async interceptAllOutboundHttp(): Promise<never> {
    throw noSandboxes();
  }

  async interceptOutboundHttps(): Promise<never> {
    throw noSandboxes();
  }

  async snapshotContainer(): Promise<never> {
    throw noSandboxes();
  }

  async exec(): Promise<never> {
    throw noSandboxes();
  }
}

function noSandboxes(): Error {
  return new Error(
    "This Worker runs without containers, so agents have no sandbox here. An agent on a runner works.",
  );
}
