import { Button, Input, Stack, Text } from "@earendil-works/elanor-react";
import { ErrorLine, type ThingSettingsProps, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import styles from "./connection-settings.module.css";
import type { ConnectionKind } from "./contract.ts";
import { messages } from "./messages.ts";

export const SETTINGS_READ = ["url", "hasToken", "error"] as const;

type Props = ThingSettingsProps<typeof ConnectionKind, typeof SETTINGS_READ>;

/** The connection's part of Pi's Settings: which Worker the agents run on. */
export function ConnectionSettings({ held, readOnly }: Props) {
	const { t } = useMessages(messages);
	const { url, hasToken, error } = held.data;
	return (
		<Stack gap="medium">
			<Text className={styles.quiet}>{url !== "" && hasToken ? t("connectedTo", url) : t("notConfigured")}</Text>
			{!readOnly && <ConfigureForm held={held} />}
			<ErrorLine text={error === "" ? undefined : error} />
		</Stack>
	);
}

function ConfigureForm({ held }: { readonly held: Props["held"] }) {
	const setup = held.can.setup;
	const action = useAction(held);
	const { t } = useMessages(messages);
	const [url, setUrl] = useState(held.data.url);
	const [token, setToken] = useState("");
	if (setup === undefined) return null;
	return (
		<form
			className={styles.form}
			onSubmit={(event) => {
				event.preventDefault();
				if (url !== "" && token !== "") void action.run((ctx) => setup.configure({ url, token }, ctx));
			}}
		>
			<Input
				aria-label={t("address")}
				placeholder={t("address")}
				value={url}
				onChange={(e) => setUrl(e.currentTarget.value)}
			/>
			<Input
				aria-label={t("token")}
				autoComplete="off"
				placeholder={t("token")}
				type="password"
				value={token}
				onChange={(e) => setToken(e.currentTarget.value)}
			/>
			<div className={styles.buttons}>
				<Button type="submit" pending={action.pending} disabled={url === "" || token === ""}>
					{t("save")}
				</Button>
				<Button
					data-cloud-import
					hierarchy="secondary"
					pending={action.pending}
					onClick={() => void action.run((ctx) => setup.importFromCli(ctx))}
				>
					{t("importFromCli")}
				</Button>
			</div>
			<ErrorLine text={action.error} />
		</form>
	);
}
