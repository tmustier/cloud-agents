import type { Connector, ConnectorStatusRow } from "./connector-policy.ts";

/** Why agents can't use a connection, and what would help. */
export type ConnectionProblem = {
  id: string;
  why: string;
  /** Whether its owner mends it by signing in, which they can do from a card. */
  signIn: boolean;
};

/** What keeps a connection from working; undefined while its tools can be called. */
export function problemOf({
  id,
  auth,
  state,
  error,
  recovery,
  offered,
}: Pick<ConnectorStatusRow, "id" | "auth" | "state" | "error" | "recovery" | "offered">):
  | ConnectionProblem
  | undefined {
  const problem = (why: string, signIn = false) => ({ id, why, signIn });
  if (state === "not connected" || state === "authenticating") {
    return auth === "bearer"
      ? problem("It has no API key yet.")
      : problem("Your owner hasn't finished signing in to it.", true);
  }
  if (recovery === "sign-in") {
    return problem(error ?? "Its sign-in has ended.", true);
  }
  // Agents call a server themselves, so one that couldn't be reached for its list may answer them.
  if (offered > 0) {
    return undefined;
  }
  switch (state) {
    case "ready":
      return problem("It has no tools that you may use.");
    case "failed":
      return problem(error ?? "It couldn't be reached.");
    default:
      return problem("It is still connecting.");
  }
}

const HOW_TO_SIGN_IN =
  "Your owner can sign in from a card with one button, which `connect` in ask_owner shows them. A message then tells you that it worked, and tool_search finds its tools.";

/** What a call gets whose connection has no sign-in, or one that the service ended. */
export const notSignedIn = (id: string): string =>
  `${id} isn't signed in, or the service ended the sign-in. ${HOW_TO_SIGN_IN}`;

/** What an agent is told of a connection that doesn't work. */
export const problemText = ({ why, signIn }: Omit<ConnectionProblem, "id">): string =>
  `Not working now: ${why} ${signIn ? HOW_TO_SIGN_IN : "Your owner sees it in Settings, under Connections."}`;

type Named = Pick<Connector, "id" | "service">;

/** Which of `connectors` the words of a search name: `gmail alt` is gmail-alt, and not gmail too. */
function namedIn(query: string, connectors: ReadonlyArray<Named>): Set<string> {
  let left = query.toLowerCase();
  const named = new Set<string>();
  for (const { id } of [...connectors].toSorted((a, b) => b.id.length - a.id.length)) {
    const name = new RegExp(`(?<![a-z0-9-])${id.replaceAll("-", "[-_ ]")}(?![a-z0-9-])`, "g");
    if (name.test(left)) {
      named.add(id);
      left = left.replaceAll(name, " ");
    }
  }
  return named;
}

export type SearchPlan = {
  /** The connections that the words name and that work. */
  named: ReadonlySet<string>;
  /** The named connections that don't work. */
  broken: ReadonlyArray<ConnectionProblem>;
  /** Connections whose tools are left out: those that don't work, and other accounts of one that was named. */
  hidden: ReadonlySet<string>;
  /** Said before what was found. */
  note?: string;
  /** Whether nothing that was named works, so that there is nothing to look for. */
  isOver: boolean;
};

/** What a search for tools leaves out and says, by which connections it names and which of them work. */
export function planSearch(
  query: string,
  connectors: ReadonlyArray<Named>,
  problems: ReadonlyArray<ConnectionProblem>,
): SearchPlan {
  const named = namedIn(query, connectors);
  const broken = problems.filter(({ id }) => named.has(id));
  const serviceOf = ({ id, service }: Named) => service ?? id;
  const services = new Set(
    connectors.flatMap((one) => (broken.some(({ id }) => id === one.id) ? [serviceOf(one)] : [])),
  );
  const others = connectors.filter(
    (one) =>
      services.has(serviceOf(one)) &&
      !named.has(one.id) &&
      problems.every(({ id }) => id !== one.id),
  );
  const hidden = new Set([...problems.map(({ id }) => id), ...others.map(({ id }) => id)]);
  const working = new Set([...named].filter((id) => !hidden.has(id)));
  if (broken.length === 0) {
    return { named: working, broken, hidden, isOver: false };
  }
  const elsewhere =
    others.length === 0
      ? []
      : [
          `Tools of ${others.map(({ id }) => id).join(", ")} are left out, as they reach another account.`,
        ];
  return {
    named: working,
    broken,
    hidden,
    note: [...broken.map((one) => `${one.id}: ${problemText(one)}`), ...elsewhere].join("\n"),
    isOver: broken.length === named.size,
  };
}
