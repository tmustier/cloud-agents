import type { ReactNode } from "react";
import type { Problem } from "./problem.ts";
import { Loading } from "./cloud.tsx";

import { Notice } from "./notice.tsx";

export function ReadAgain({
  of: { value, problem, refresh },
  cover = <Loading />,
}: {
  of: { value: unknown; problem: Problem | undefined; refresh: () => Promise<void> };
  cover?: ReactNode;
}) {
  return (
    <>
      <Notice problem={problem} retry={() => void refresh()} />
      {value === undefined && problem === undefined && cover}
    </>
  );
}
