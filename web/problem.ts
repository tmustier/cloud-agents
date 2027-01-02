export type Problem = {
  text: string;
  signedOut: boolean;
  /** The way to the server failed or is slow, rather than what was asked of it. */
  isConnection?: true;
  /** What the page still shows in spite of it. */
  showing?: string;
  /** Says what to do next, not that something went wrong. */
  isHint?: true;
  /** Where what was written went, for a button that opens it. */
  opens?: string;
  /** What the browser or a server called it, where `text` says it in other words or leaves out its kind. */
  detail?: string;
};

/** A problem with reading again what the page already shows. */
export function stillShowing(problem: Problem, showing: string): Problem {
  return { ...problem, text: problem.text.replace(/\.$/, ""), showing };
}

export function problemOf(error: unknown): Problem {
  if (error instanceof Error && error.name === "SignedOut") {
    return { text: error.message, signedOut: true };
  }
  if (error instanceof Error && error.name === "TimeoutError") {
    return { text: "The server didn’t respond in time.", signedOut: false, isConnection: true };
  }
  // WebKit ends a fetch with this when iOS puts the page away before the answer comes.
  if (error instanceof Error && error.name === "AbortError") {
    return {
      text: "The connection was cut off before the server responded.",
      signedOut: false,
      isConnection: true,
      detail: String(error),
    };
  }
  if (error instanceof TypeError) {
    return {
      text: navigator.onLine === false ? "You’re offline." : "Can’t reach the server.",
      signedOut: false,
      isConnection: true,
    };
  }
  if (!(error instanceof Error)) {
    return { text: String(error), signedOut: false };
  }
  const { cause } = error;
  const detail = cause instanceof Error ? String(cause) : error.name === "Error" ? "" : `${error}`;
  return { text: error.message, signedOut: false, ...(detail !== "" && { detail }) };
}

/** `text` as a sentence, for putting before another one. */
export const asSentence = (text: string): string => {
  const said = text.trim();
  return said === "" || /[.!?…:)"”’]$/.test(said) ? said : `${said}.`;
};
