/** Cloudflare Access wants the reader to sign in again, or another tab has replaced this sign-in. */
export class SignedOut extends Error {
  override name = "SignedOut";
  readonly wasWriting =
    typeof document !== "undefined" &&
    Boolean(document.activeElement?.closest("[contenteditable], input, textarea"));
  constructor(readonly elsewhere = false) {
    super("You're signed out.");
  }
}

const lifetime = new AbortController();
/** One document belongs to one sign-in. Signing back in opens a new document. */
export const ownerSignal = lifetime.signal;
export let departure: SignedOut | undefined;

export function onDeparture(notify: () => void) {
  ownerSignal.addEventListener("abort", notify, { once: true });
  return () => ownerSignal.removeEventListener("abort", notify);
}

export const SESSION = "kept/list-session";
export type Session = { id: string; owner?: string };

/**
 * Explicit lifecycle of this document's owner session.
 * `challenged` and `certified` are distinct phases so `challenged && certified` is unrepresentable.
 */
export type OwnerSession =
  | {
      readonly phase: "unverified";
      readonly session: Session | undefined;
      readonly marker: string | undefined;
      readonly onDevice: boolean;
    }
  | {
      readonly phase: "certified";
      readonly session: Session | undefined;
      readonly marker: string | undefined;
      readonly onDevice: boolean;
      readonly owner: string;
    }
  | {
      readonly phase: "challenged";
      readonly session: Session | undefined;
      readonly marker: string | undefined;
      readonly onDevice: boolean;
    }
  | {
      readonly phase: "departed";
      readonly session: Session | undefined;
      readonly reason: SignedOut;
    };

let state: OwnerSession = {
  phase: "unverified",
  session: undefined,
  marker: undefined,
  onDevice: false,
};

export let session: Session | undefined;
export let challenged = false;

/** Current owner session state. */
export const ownerSession = (): OwnerSession => state;

function setState(next: OwnerSession): void {
  state = next;
  session = next.session;
  challenged = next.phase === "challenged";
  if (next.phase === "departed") {
    departure = next.reason;
  }
}

export const MEDIA_CACHE = "kept-media-v1";

/** Deletes the owner-scoped Cache Storage bucket used for media previews. */
export function clearKeptMedia(): void {
  if (typeof caches === "undefined") {
    return;
  }
  void caches.delete(MEDIA_CACHE).catch(() => {});
}

function leave(reason: SignedOut): void {
  if (state.phase === "departed") {
    return;
  }
  setState({ phase: "departed", session: state.session, reason });
  clearKeptMedia();
  lifetime.abort(reason);
}

function current(): string | undefined {
  try {
    return localStorage.getItem(SESSION) ?? undefined;
  } catch {
    return undefined;
  }
}

export const isOwner = <T>(value: T): value is T & string =>
  typeof value === "string" && value.length > 0 && value.isWellFormed();

function sessionOf(raw: string | undefined): Session | undefined {
  if (raw === undefined) {
    return undefined;
  }
  try {
    const saved: unknown = JSON.parse(raw);
    if (
      saved !== null &&
      typeof saved === "object" &&
      "id" in saved &&
      typeof saved.id === "string" &&
      saved.id.length > 0
    ) {
      if (!("owner" in saved)) {
        return { id: saved.id };
      }
      if (isOwner(saved.owner)) {
        return { id: saved.id, owner: saved.owner };
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** Picks up the sign-in the other tabs know. False for a damaged reservation. */
export function readDeviceSession(): boolean {
  if (state.phase === "departed") {
    return false;
  }
  const nextMarker = current();
  const nextSession = sessionOf(nextMarker);
  const nextOnDevice = nextSession !== undefined;
  setState({ ...state, session: nextSession, marker: nextMarker, onDevice: nextOnDevice });
  return nextMarker === undefined || nextOnDevice;
}

/** Reserves a generation before even the first request, so a late response cannot revive it. */
export function reserveSession(owner?: string): void {
  if (state.phase === "departed") {
    return;
  }
  const id =
    state.session !== undefined && state.session.owner === undefined
      ? state.session.id
      : crypto.randomUUID();
  const nextSession: Session = { id, ...(owner !== undefined && { owner }) };
  const serialized = JSON.stringify(nextSession);
  try {
    localStorage.setItem(SESSION, serialized);
    setState({ ...state, session: nextSession, marker: serialized, onDevice: true });
  } catch {
    setState({ ...state, session: nextSession, marker: current(), onDevice: false });
  }
}

/** Checks the device too: another tab may have changed it before the storage event was delivered. */
export function stillSignedInHere(owner?: string): boolean {
  if (state.phase !== "departed" && state.session !== undefined) {
    const now = current();
    if (state.marker !== now) {
      const confirmed = sessionOf(now);
      if (confirmed && confirmed.id === state.session.id && state.session.owner === undefined) {
        setState({ ...state, session: confirmed, marker: now, onDevice: true });
      } else {
        leave(new SignedOut(true));
      }
    }
  }
  if (
    state.phase !== "departed" &&
    owner !== undefined &&
    state.session?.owner !== undefined &&
    state.session.owner !== owner
  ) {
    leave(new SignedOut());
  }
  return state.phase !== "departed";
}

export const holdsDevice = (): boolean =>
  state.phase !== "departed" && state.onDevice && stillSignedInHere();
export const canPersist = (): boolean => state.phase !== "challenged" && holdsDevice();

export function forgetAll(): void {
  clearKeptMedia();
  if (stillSignedInHere()) {
    leave(new SignedOut());
  }
}

export function checkOwner(owner?: string): void {
  if (!stillSignedInHere(owner)) {
    ownerSignal.throwIfAborted();
  }
}

export function forOwner(signal?: AbortSignal | null): AbortSignal {
  checkOwner();
  return signal ? AbortSignal.any([ownerSignal, signal]) : ownerSignal;
}

if (typeof window !== "undefined") {
  window.addEventListener(
    "storage",
    ({ key }) => {
      if (key === SESSION || key === null) {
        stillSignedInHere();
      }
    },
    { signal: ownerSignal },
  );
  window.addEventListener("pageshow", () => stillSignedInHere(), { signal: ownerSignal });
}

// agent-default (not a user rule): 2026-12-22
export const TIMEOUT_MS = 30_000;
let confirming: Promise<void> | undefined;
let requests = new AbortController();

/** Only a live answer identifies the writer. The device tells us whom to expect. */
export function confirmOwner(owner: string): void {
  if (!isOwner(owner)) {
    throw new TypeError("Couldn't confirm who is signed in.");
  }
  checkOwner(owner);
  if (state.phase === "departed") {
    ownerSignal.throwIfAborted();
  }
  if (state.session !== undefined && state.session.owner === undefined) {
    reserveSession(owner);
  }
  if (state.phase !== "departed") {
    setState({
      phase: "certified",
      session: state.session,
      marker: state.marker,
      onDevice: state.onDevice,
      owner,
    });
  }
}

const refused = (response: Response) =>
  response.status === 401 || response.type === "opaqueredirect";
const WHO = "/api/whoami";

async function verify(): Promise<void> {
  const response = await fetchForOwner(WHO, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  const person: unknown = response.ok ? await response.json().catch(() => undefined) : undefined;
  if (
    typeof person !== "object" ||
    person === null ||
    !("owner" in person) ||
    typeof person.owner !== "string"
  ) {
    throw new TypeError("Couldn't confirm who is signed in.");
  }
  confirmOwner(person.owner);
}

function confirm(): Promise<void> {
  confirming ??= verify().finally(() => {
    confirming = undefined;
  });
  return confirming;
}

/** An initial write from a cached page or a request after a refusal waits for the current login. */
export function beforeRequest(writing: boolean): Promise<void> | undefined {
  checkOwner();
  return state.phase === "challenged" ||
    (writing && state.phase !== "certified" && state.session !== undefined)
    ? confirm()
    : undefined;
}

/** The Worker compares this with the actual sign-in before acting, even on a retry. */
export function ownerHeaders(init?: HeadersInit): Headers {
  const headers = new Headers(init);
  if (state.session?.owner !== undefined) {
    headers.set("x-page-owner", encodeURIComponent(state.session.owner));
  }
  return headers;
}

/** A resource may refuse a request without the whole page having lost its sign-in. */
export async function checkAccess(response: Response, signal: AbortSignal): Promise<void> {
  checkOwner();
  signal.throwIfAborted();
  if (refused(response) && state.phase !== "challenged" && state.phase !== "departed") {
    setState({
      phase: "challenged",
      session: state.session,
      marker: state.marker,
      onDevice: state.onDevice,
    });
    const previous = requests;
    requests = new AbortController();
    previous.abort(new TypeError("Checking who is signed in."));
  }
  if (state.phase === "challenged") {
    await confirm();
    if (refused(response)) {
      throw new TypeError("The server refused this request. Try again.");
    }
  }
}

export async function fetchForOwner(url: string, init: RequestInit = {}): Promise<Response> {
  const identity = url === WHO;
  const writing = init.method !== undefined && init.method !== "GET";
  const wait = identity ? undefined : beforeRequest(writing);
  if (wait !== undefined) {
    await wait;
  }
  const owner = forOwner(init.signal);
  const signal = identity || writing ? owner : AbortSignal.any([owner, requests.signal]);
  signal.throwIfAborted();
  const headers = url.startsWith("/api/") ? ownerHeaders(init.headers) : new Headers(init.headers);
  const response = await fetch(url, { ...init, headers, redirect: "manual", signal });
  if (identity) {
    if (refused(response)) {
      forgetAll();
    }
    checkOwner();
  } else {
    await checkAccess(response, signal);
  }
  return response;
}
