import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { answers } from "./answers.ts";
import { Loading } from "./cloud.tsx";
import { back, useAnswer } from "./hooks.ts";
import { BackIcon } from "./icons.tsx";
import { InOrder } from "./in-order.tsx";
import { placePath } from "./places.ts";
import { usePlansLeft } from "./plan-limits.tsx";
import type { Known } from "./question.ts";
import { ModelSignIns, SignInsCover } from "./settings-models.tsx";
import { UsageCover } from "./usage-cover.tsx";
import { ModelUse, useModelUse } from "./usage-models.tsx";

/** The model providers, with what is left of each subscription, and what the agents used of their models. */
export function ModelsPage({
  list,
}: {
  list: Pick<Known<ReadonlyArray<AgentRow>>, "value" | "problem">;
}) {
  const signIns = useAnswer(answers.signIns);
  const { planOf, read: limits } = usePlansLeft();
  const use = useModelUse();
  return (
    <section className="chat" aria-label="Models">
      <header className="bar">
        <button
          type="button"
          className="icon only-narrow"
          aria-label="All agents"
          onClick={() => back(placePath())}
        >
          <BackIcon />
        </button>
        <h1 className="shown">Models</h1>
        {use.isUpdating && (
          <div className="updating" role="status">
            <Loading says="Updating…" />
          </div>
        )}
      </header>
      <div className="scroll">
        <div className="rows usage models-page">
          <InOrder
            says="Loading your models…"
            parts={[
              {
                key: "providers",
                needs: [signIns, limits],
                cover: <SignInsCover />,
                content: <ModelSignIns signIns={signIns} planOf={planOf} />,
              },
              {
                key: "use",
                needs: [list],
                cover: <UsageCover count={use.days} isWhole />,
                content: <ModelUse agents={list.value ?? []} read={use} />,
              },
            ]}
            wrap={(key, drawn) =>
              key === "providers" ? (
                <div key={key} className="settings-part">
                  {drawn}
                </div>
              ) : (
                drawn
              )
            }
          />
        </div>
      </div>
    </section>
  );
}
