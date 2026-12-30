import { Dropdown } from "@earendil-works/elanor-react";
import { idOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { LocationChoice, LocationChoiceOrNull } from "@earendil-works/pi-roam/v1/sessions";
import { CloudIcon, ComputerIcon, FolderIcon, useMessages, useThing, useThings } from "@earendil-works/pi-roam/v1/web";
import { useOpenCommandMenu } from "@earendil-works/pi-roam/v1/web/commands";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { commandsAt } from "@earendil-works/pi-roam/v1/web/kit";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { isValidElement, type ReactElement, useEffect, useState } from "react";
import { CloudMachine, type ConnectionId, ConnectionKind } from "../cloud/contract.ts";
import { messages } from "./messages.ts";
import styles from "./start-where.module.css";

/** What Pi's start screen lets its own Change location… command change. */
type Holder = {
	readonly workspace: WorkspaceId;
	readonly value: LocationChoiceOrNull;
	readonly onChange: (choice: LocationChoice) => unknown;
};
type Page = ReactElement<{ readonly holder: Holder }>;

const CHANGE_LOCATION = "pi.sessions.change-location";

function pageAt(element: Element): Page | undefined {
	const command = commandsAt(element).find((one) => one.command === CHANGE_LOCATION);
	const answer: unknown = command?.handler.run(undefined);
	const page = typeof answer === "object" && answer !== null && "page" in answer ? answer.page : undefined;
	return isValidElement<Partial<Page["props"]>>(page) && page.props.holder?.onChange !== undefined
		? (page as Page)
		: undefined;
}

/** On Pi's start screen: whether a new session runs on this device, another one or in the cloud. */
export function StartWhere({ where }: ComposerButtonProps) {
	return where.session === undefined ? <Where workspace={where.workspace} /> : null;
}

/** Pi's own choice for the session about to start, read again whenever its sentence above the composer changes. */
function useStartPage(element: HTMLElement | null) {
	const [page, setPage] = useState<Page>();
	useEffect(() => {
		if (element === null) return;
		const read = () => setPage(pageAt(element));
		read();
		const start = element.closest("[data-coding-start-composer]");
		if (start === null) return;
		const sentence = new MutationObserver(read);
		sentence.observe(start, { subtree: true, childList: true, characterData: true });
		return () => sentence.disconnect();
	}, [element]);
	return page;
}

const FOLDER = "folder";

function Where({ workspace }: { readonly workspace: WorkspaceId }) {
	const connections = useThings(workspace, { kind: ConnectionKind });
	const row = connections.kind === "ready" ? connections.rows[0] : undefined;
	const thing = row && idOf(ConnectionKind, row);
	return thing ? (
		<ConnectedWhere workspace={workspace} thing={thing} />
	) : (
		<Picker workspace={workspace} configured={false} />
	);
}
function ConnectedWhere({ workspace, thing }: { workspace: WorkspaceId; thing: ConnectionId }) {
	const hold = useThing(ConnectionKind, workspace, thing, ["hasToken", "url"]);
	return (
		<Picker
			workspace={workspace}
			configured={hold.kind === "ready" && hold.held.data.hasToken && !!hold.held.data.url}
		/>
	);
}
function Picker({ workspace, configured }: { workspace: WorkspaceId; configured: boolean }) {
	const { t } = useMessages(messages);
	const [element, setElement] = useState<HTMLElement | null>(null);
	const page = useStartPage(element);
	const openMenu = useOpenCommandMenu();
	const machines = useMachines(workspace);
	const devices = useThings(workspace, { kind: ThisDevice });
	const clouds = useThings(workspace, { kind: CloudMachine });
	const device = devices.kind === "ready" ? devices.rows[0]?.thing : undefined;
	const cloud = clouds.kind === "ready" ? clouds.rows[0]?.thing : undefined;
	const rows = machines.kind === "ready" ? machines.rows.filter(({ access }) => access === "use") : [];
	const holder = page?.props.holder;
	const value = holder?.value;
	const chosen = value === null ? device : value?.kind === "folder" ? value.location.machine : value?.machine;
	const name = rows.find(({ machine }) => machine === chosen)?.name;
	const iconOf = (machine: string | undefined) => (machine === cloud ? <CloudIcon /> : <ComputerIcon />);
	const pick = (machine: MachineId | typeof FOLDER) => {
		if (machine !== FOLDER) holder?.onChange({ kind: "scratch", machine });
		else if (page !== undefined) openMenu?.({ title: t("whereItRuns"), page });
	};
	return (
		<span ref={setElement} className={styles.where} data-cloud-where="">
			{holder !== undefined && name !== undefined && (
				<Dropdown.Root value={chosen as string} onValueChange={(next) => next !== null && pick(next as MachineId)}>
					<Dropdown.Trigger
						variant="ghost"
						density="compact"
						aria-label={t("whereItRuns")}
						className={styles.trigger}
					>
						{iconOf(chosen)}
						{name}
					</Dropdown.Trigger>
					<Dropdown.Portal>
						<Dropdown.Positioner>
							<Dropdown.Popup>
								{rows.map((row) => (
									<Dropdown.Item
										key={row.machine}
										value={row.machine}
										disabled={row.status === "unavailable" || (row.machine === cloud && !configured)}
									>
										<Dropdown.ItemText>
											<span className={styles.machine}>
												{iconOf(row.machine)}
												{row.name}
											</span>
										</Dropdown.ItemText>
									</Dropdown.Item>
								))}
								{openMenu !== undefined && (
									<Dropdown.Item value={FOLDER}>
										<Dropdown.ItemText>
											<span className={styles.machine}>
												<FolderIcon />
												{t(chosen === cloud ? "chooseRepository" : "chooseFolder")}
											</span>
										</Dropdown.ItemText>
									</Dropdown.Item>
								)}
							</Dropdown.Popup>
						</Dropdown.Positioner>
					</Dropdown.Portal>
				</Dropdown.Root>
			)}
		</span>
	);
}
