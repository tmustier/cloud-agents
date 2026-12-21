import { ButtonLink, Container, Text } from "@earendil-works/elanor-react";
import { defineFacet, PI_WORKSPACE, Translations, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	type AppProps,
	appView,
	ErrorLine,
	HostedView,
	homePath,
	pageHold,
	type RouteShape,
	SettingsIcon,
	thingPage,
	useLinkHref,
	useMessages,
	useThings,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import styles from "./agent-chat.module.css";
import { AgentsScreen } from "./agents-view.tsx";
import { CloudApp, ConnectionKind, ConnectionView, screenRoute } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	thingPage(self, ConnectionKind, {
		title: messages.message("kindTitle"),
		icon: SettingsIcon,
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
	appView(self, {
		id: CloudApp,
		title: messages.message("appTitle"),
		icon: SettingsIcon,
		component: CloudHome,
		route: passThrough,
	});
	pageHold(self, AgentsLink);
	self.contribute(Translations, messages.translations);
});

function AgentsLink() {
	const href = useLinkHref();
	const { t } = useMessages(messages);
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
