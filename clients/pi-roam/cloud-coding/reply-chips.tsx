import { Chip } from "@earendil-works/elanor-react";
import { ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import type { AgentRow } from "../cloud/contract.ts";
import type { Cloud } from "../cloud/contract.web.ts";
import { repliesTo } from "./likely-replies.ts";
import { messages } from "./messages.ts";
import styles from "./watch-chips.module.css";

/** The Worker's model wrote the replies after reading what may come from anywhere; only these are sent as they are. */
const AT_ONCE: ReadonlySet<string> = new Set(["Yes", "No"]);

/** Likely replies, one press away: Yes and No go at once, the others into the message box to change or send. */
export function ReplyChips({
	agent,
	row,
	use,
	insert,
	focus,
}: {
	readonly agent: string;
	readonly row: AgentRow | undefined;
	readonly use: Pick<Cloud["use"], "send"> | undefined;
	readonly insert: (text: string) => void;
	readonly focus: () => void;
}) {
	const { t } = useMessages(messages);
	const { run, pending, error } = useAction();
	const about = row?.saidThrough;
	const [answered, setAnswered] = useState<number>();
	const replies = about !== undefined && answered === about ? [] : repliesTo(row);
	if (replies.length === 0 && error === undefined) return null;
	return (
		<>
			{replies.map((reply) => {
				const atOnce = AT_ONCE.has(reply) && use !== undefined;
				return (
					<Chip.Root key={reply} data-cloud-reply={reply}>
						<Chip.Label>
							<button
								type="button"
								className={styles.when}
								disabled={pending}
								aria-description={atOnce ? t("replySends") : t("replyWrites")}
								onClick={() => {
									if (!atOnce) {
										insert(reply);
										focus();
										return;
									}
									setAnswered(about);
									void run((ctx) => use.send({ agent, text: reply }, ctx)).then((result) => {
										if (result.kind !== "done") setAnswered(undefined);
									});
								}}
							>
								{reply}
							</button>
						</Chip.Label>
					</Chip.Root>
				);
			})}
			{error !== undefined && <ErrorLine text={error} />}
		</>
	);
}
