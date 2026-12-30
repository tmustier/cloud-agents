import { plugin } from "@earendil-works/pi-roam/v1/web";
import type { ApprovalRow } from "./contract.ts";
import type { Cloud } from "./in-cloud.tsx";

export { Connection, type Lists, OfSession, type SessionAgent } from "./connection-held.tsx";
export { useFreshList } from "./fresh-list.ts";
export { type Cloud, InCloud } from "./in-cloud.tsx";
export { useSeen } from "./session-shown.tsx";
export { useWaiting, type Waiting } from "./waiting-requests.tsx";

const cloudWeb = plugin("tmustier.cloud");

/** A cloud session's desktop, beside its chat. This plugin draws none: whoever implements the token does. */
export const DesktopPane = cloudWeb.sidePart<undefined>("desktop");

export type ApprovalsProps = {
	/** The connection's `decide`; left out, the calls show without their buttons. */
	readonly use: Pick<Cloud["use"], "decide"> | undefined;
	readonly approvals: readonly ApprovalRow[];
	/** The Worker's address, for what an approval links to. */
	readonly url?: string | undefined;
};

/** The calls that wait for a person's yes, each with what it would do and its buttons. */
export const Approvals = cloudWeb.component<ApprovalsProps>("approvals");
