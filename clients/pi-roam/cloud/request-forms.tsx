import { Button, Input } from "@earendil-works/elanor-react";
import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { type RequestFormProps, requestForm, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { Approval, ApprovalLine } from "./approvals.tsx";
import { Connection } from "./connection-held.tsx";
import { messages } from "./messages.ts";
import styles from "./request-forms.module.css";
import { type ApprovalInput, ApprovalRequest, type QuestionInput, QuestionRequest } from "./requests.ts";

/**
 * How the cloud agents' requests are answered wherever Pi draws a request: its Inbox, a session's requests, and what
 * another plugin makes of either.
 */
export function cloudRequestForms(self: FacetSelf): void {
	requestForm(self, QuestionRequest, QuestionForm);
	requestForm(self, ApprovalRequest, ApprovalForm, {
		description: ({ input }) => <ApprovalLine approval={input} />,
	});
}

/** A cloud agent's question: its options, one press each, a field for other words, and Skip. */
export function QuestionForm({
	input,
	status,
	canAnswer,
	pending,
	answer,
	decline,
}: RequestFormProps<QuestionInput, { text: string }>) {
	const { t } = useMessages(messages);
	const [words, setWords] = useState("");
	const said = words.trim();
	const open = status === "open" && canAnswer;
	return (
		<div className={styles.form} data-cloud-question={input.id}>
			{input.options.length > 0 && (
				<div className={styles.options}>
					{input.options.map((option) => (
						<button
							key={option.label}
							type="button"
							disabled={!open || pending}
							className={option.label === input.pick ? `${styles.option} ${styles.picked}` : styles.option}
							onClick={() => void answer({ text: option.label })}
						>
							<span>
								{option.label}
								{option.label === input.pick && <span className={styles.pick}> · {t("agentPick")}</span>}
							</span>
							{option.about !== undefined && <span className={styles.quiet}>{option.about}</span>}
							{option.against !== undefined && <span className={styles.quiet}>− {option.against}</span>}
							{option.effect !== undefined && <span className={styles.quiet}>{option.effect}</span>}
						</button>
					))}
				</div>
			)}
			{open && (
				<form
					className={styles.words}
					onSubmit={(event) => {
						event.preventDefault();
						if (said !== "") void answer({ text: said });
					}}
				>
					<Input
						aria-label={`${t("answerInWords")}: ${input.question}`}
						autoComplete="off"
						placeholder={input.options.length > 0 ? t("somethingElse") : t("answerInWords")}
						value={words}
						disabled={pending}
						maxLength={4000}
						onChange={(event) => setWords(event.currentTarget.value)}
					/>
					<Button type="submit" pending={pending} disabled={said === ""}>
						{t("sendAnswer")}
					</Button>
					<Button hierarchy="tertiary" pending={pending} onClick={() => void decline()}>
						{t("skipQuestion")}
					</Button>
				</form>
			)}
		</div>
	);
}

function ApprovalForm({
	input,
	status,
	canAnswer,
	answer,
}: RequestFormProps<ApprovalInput, { allow: boolean; reason?: string | undefined }>) {
	const approval = {
		key: input.key,
		agentId: input.agent,
		taskId: input.task,
		tool: input.tool,
		arguments: input.arguments,
		createdAt: input.createdAt,
		until: input.until,
	};
	const use =
		status === "open" && canAnswer
			? {
					decide: async (
						decision: { readonly allow: boolean; readonly reason?: string | undefined },
						ctx: Parameters<typeof answer>[1],
					) => {
						await answer(
							{ allow: decision.allow, ...(decision.reason === undefined ? {} : { reason: decision.reason }) },
							ctx,
						);
						return null;
					},
				}
			: undefined;
	return (
		<Connection>
			{(held) => <Approval use={use} approval={approval} url={held.data.url === "" ? undefined : held.data.url} />}
		</Connection>
	);
}
