export type Problem = {
  text: string;
  signedOut: boolean;
  /** The way to the server failed or is slow, rather than what was asked of it. */
  isConnection?: true;
  /** What the page still shows in spite of it. */
  showing?: string;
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
    return { text: "The server didn’t answer in time.", signedOut: false, isConnection: true };
  }
  if (error instanceof TypeError) {
    return {
      text: navigator.onLine === false ? "You’re offline." : "Can’t reach the server.",
      signedOut: false,
      isConnection: true,
    };
  }
  return { text: error instanceof Error ? error.message : String(error), signedOut: false };
}
