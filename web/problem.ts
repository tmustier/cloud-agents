export type Problem = {
  text: string;
  signedOut: boolean;
  isConnection?: true;
  showing?: string;
  isHint?: true;
  opens?: string;
  detail?: string;
};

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
  // WebKit ends a fetch with this when iOS suspends the page before the response arrives.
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

export const asSentence = (text: string): string => {
  const said = text.trim();
  return said === "" || /[.!?…:)"”’]$/.test(said) ? said : `${said}.`;
};
