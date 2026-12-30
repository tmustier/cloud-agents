import {
	defineFacet,
	idOf,
	PI_WORKSPACE,
	type Translation,
	Translations,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ComputerIcon, pageHold, useThing, useThings, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { composerPart, entryRenderer, SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import type { CloudSession } from "../cloud/contract.ts";
import { type ConnectionId, ConnectionKind } from "../cloud/contract.ts";
import { DesktopPane, useWaiting } from "../cloud/contract.web.ts";
import { ArchiveSection } from "./archive-section.tsx";
import { markStyle, waitingStyle } from "./cloud-mark.ts";
import { CloudMessage, MessageEntry } from "./cloud-message.tsx";
import { DesktopInBar, DesktopInHeader, DesktopView } from "./desktop-pane.tsx";
import { messages } from "./messages.ts";
import { addStyle } from "./page-style.ts";
import { lookPlugin } from "./plugin.ts";
import { StartWhere } from "./start-where.tsx";
import { cloudToolCards } from "./tool-cards.tsx";
import { WaitsBelow } from "./watch-chips.tsx";

const READ_SESSIONS = ["sessions"] as const;
const NONE: readonly CloudSession[] = [];

/** Pi's own words this plugin replaces. */
const PI_WORDS: readonly Translation[] = [
	{ namespace: "pi.coding", locale: "en", override: true, messages: { whatToDo: "What should the agent do?" } },
];

export default defineFacet((_host, self) => {
	pageHold(self, CloudMarks);
	cloudToolCards(self);
	self.contribute(CodingRailSections, [
		{ slot: "body", part: lookPlugin.id("archive"), order: 51, component: ArchiveSection },
	]);
	self.contribute(SessionParts, [
		{ slot: "header", part: lookPlugin.id("desktop-open"), component: DesktopInHeader },
		sidePart({
			token: DesktopPane,
			title: messages.message("desktop"),
			icon: ComputerIcon,
			component: DesktopView,
			commands: DesktopInBar,
			// Pi's "+" menu can't leave it out of a session on this machine; the button in the bar can.
			opens: "open",
		}),
	]);
	composerPart(self, { slot: "footer", part: lookPlugin.id("where"), component: StartWhere });
	composerPart(self, { slot: "below", part: lookPlugin.id("watches"), component: WaitsBelow });
	entryRenderer(self, MessageEntry, CloudMessage);
	self.contribute(Translations, [...messages.translations, ...PI_WORDS]);
});

/** Marks the sessions that run in the cloud in every list of Pi's. */
function CloudMarks() {
	const global = useWorkspace(PI_WORKSPACE, ["info"]);
	const info = global.kind === "ready" ? global.held.data.info : undefined;
	return info?.present === true ? <MarksOn pi={info.workspace} /> : null;
}

function MarksOn({ pi }: { readonly pi: WorkspaceId }) {
	const connections = useThings(pi, { kind: ConnectionKind });
	const row = connections.kind === "ready" ? connections.rows[0] : undefined;
	const thing = row && idOf(ConnectionKind, row);
	return thing === undefined ? null : <Marks pi={pi} thing={thing} />;
}

function Marks({ pi, thing }: { readonly pi: WorkspaceId; readonly thing: ConnectionId }) {
	const hold = useThing(ConnectionKind, pi, thing, READ_SESSIONS);
	const sessions = hold.kind === "ready" ? hold.held.data.sessions : NONE;
	useEffect(() => {
		if (sessions.length === 0) return;
		return addStyle(markStyle(sessions.map(({ session }) => session)));
	}, [sessions]);
	const waiting = useWaiting();
	const asking = [...new Set(waiting.map(({ session }) => session))].sort().join("\n");
	useEffect(() => {
		if (asking === "") return;
		return addStyle(waitingStyle(asking.split("\n")));
	}, [asking]);
	return null;
}
