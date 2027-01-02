import type { Connector, ConnectorStatusRow } from "./connector-policy.ts";

export type ConnectionProblem = {
  id: string;
  why: string;
  signIn: boolean;
};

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

export const notSignedIn = (id: string): string =>
  `${id} isn't signed in, or the service ended the sign-in. ${HOW_TO_SIGN_IN}`;

export const problemText = ({ why, signIn }: Omit<ConnectionProblem, "id">): string =>
  `Not working now: ${why} ${signIn ? HOW_TO_SIGN_IN : "Your owner sees it in Settings, under Connections."}`;

type Named = Pick<Connector, "id" | "service">;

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
  named: ReadonlySet<string>;
  broken: ReadonlyArray<ConnectionProblem>;
  hidden: ReadonlySet<string>;
  note?: string;
  isOver: boolean;
};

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
