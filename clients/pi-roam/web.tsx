import { ButtonLink, Container, Text } from "@earendil-works/elanor-react";
import { defineFacet, PI_WORKSPACE, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	type AppProps,
	appView,
	CloudIcon,
	ComputerIcon,
	ErrorLine,
	HostedView,
	homePath,
	pageHold,
	type RouteShape,
	thingPage,
	useLinkHref,
	useMessages,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { composerPart, entryRenderer, SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useSyncExternalStore } from "react";
import styles from "./agent-chat.module.css";
import { AgentsScreen } from "./agents-view.tsx";
import { CloudMessage, MessageEntry } from "./cloud-message.tsx";
import { CloudApp, CloudMachine, ConnectionKind, ConnectionView, screenRoute } from "./contract.ts";
import { DesktopPane } from "./contract.web.ts";
import { DesktopInBar, DesktopInHeader, DesktopView } from "./desktop-pane.tsx";
import { messages } from "./messages.ts";
import { cloudPlugin } from "./plugin.ts";
import { WatchesBelow } from "./watch-chips.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, ConnectionKind, {
		title: messages.message("kindTitle"),
		icon: CloudIcon,
		views: [
			{
				id: ConnectionView,
				title: messages.message("view"),
				area: "main",
				component: AgentsScreen,
				route: screenRoute,
				read: ["url", "hasToken", "error", "agents", "approvals", "refreshedAt"],
			},
		],
	});
	thingPage(self, CloudMachine, { title: messages.message("machineTitle"), icon: CloudIcon, views: [] });
	appView(self, {
		id: CloudApp,
		title: messages.message("appTitle"),
		icon: CloudIcon,
		component: CloudHome,
		route: passThrough,
		extendIntoTitleBar: true,
	});
	pageHold(self, AgentsLink);
	self.contribute(SessionParts, [
		{ slot: "header", part: cloudPlugin.id("desktop-open"), component: DesktopInHeader },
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
	composerPart(self, { slot: "below", part: cloudPlugin.id("watches"), component: WatchesBelow });
	entryRenderer(self, MessageEntry, CloudMessage);
	self.contribute(Translations, messages.translations);
});

let appsShown = 0;
const appWatchers = new Set<() => void>();

function appCounted(by: 1 | -1) {
	appsShown += by;
	for (const changed of appWatchers) changed();
}

function watchApp(changed: () => void) {
	appWatchers.add(changed);
	return () => {
		appWatchers.delete(changed);
	};
}

function AgentsLink() {
	const inApp = useSyncExternalStore(watchApp, () => appsShown > 0);
	const href = useLinkHref();
	const { t } = useMessages(messages);
	if (inApp) return null;
	return (
		<TitleBarItem>
			<ButtonLink data-cloud-agents-link density="compact" hierarchy="tertiary" href={href(homePath([], CloudApp))}>
				{t("view")}
			</ButtonLink>
		</TitleBarItem>
	);
}

const passThrough: RouteShape<null> = {
	parse: (segments) => ({ value: null, inner: segments }),
	format: () => [],
};

function CloudHome({ route }: AppProps<null>) {
	useLayoutEffect(() => {
		appCounted(1);
		return () => appCounted(-1);
	}, []);
	const global = useWorkspace(PI_WORKSPACE, ["info"]);
	const info = global.kind === "ready" ? global.held.data.info : undefined;
	const { t } = useMessages(messages);
	if (info?.present !== true)
		return (
			<Container>
				<Text>{t("loading")}</Text>
			</Container>
		);
	return <Hosted pi={info.workspace} route={route} />;
}

function Hosted({ pi, route }: { readonly pi: WorkspaceId; readonly route: AppProps<null>["route"] }) {
	const connections = useThings(pi, { kind: ConnectionKind });
	const { t } = useMessages(messages);
	if (connections.kind === "loading")
		return (
			<Container>
				<Text>{t("loading")}</Text>
			</Container>
		);
	if (connections.kind === "failed")
		return (
			<Container>
				<ErrorLine text={connections.error} />
			</Container>
		);
	const thing = connections.kind === "ready" ? connections.rows[0]?.thing : undefined;
	if (thing === undefined)
		return (
			<Container>
				<Text>{t("noConnection")}</Text>
			</Container>
		);
	return (
		<div className={styles.app}>
			<HostedView
				target={{ kind: "thing", workspace: pi, thing }}
				view={ConnectionView}
				piece={route.inner}
				onPiece={(piece, how) => (how === "push" ? route.go(null, piece) : route.replace(null, piece))}
			/>
		</div>
	);
}
