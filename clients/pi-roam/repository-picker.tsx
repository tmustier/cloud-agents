import { SearchableDropdown } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { messages } from "./messages.ts";

/** Where a new agent starts: a GitHub repository, or an empty folder. */
export function RepositoryPicker({
	repositories,
	value,
	onChange,
}: {
	readonly repositories: readonly string[] | undefined;
	readonly value: string | null;
	readonly onChange: (repo: string | null) => void;
}) {
	const { t } = useMessages(messages);
	const none = t("noRepository");
	return (
		<SearchableDropdown.Root
			items={[none, ...(repositories ?? [])]}
			value={value ?? none}
			autoHighlight
			onValueChange={(next: string | null) => onChange(next === none ? null : next)}
		>
			<SearchableDropdown.Trigger aria-label={t("repository")} variant="ghost" density="compact">
				{value?.split("/").at(-1) ?? none}
			</SearchableDropdown.Trigger>
			<SearchableDropdown.Portal>
				<SearchableDropdown.Positioner>
					<SearchableDropdown.Popup aria-label={t("chooseRepository")}>
						<SearchableDropdown.InputGroup>
							<SearchableDropdown.Input
								aria-label={t("searchRepositories")}
								placeholder={t("searchRepositories")}
							/>
						</SearchableDropdown.InputGroup>
						<SearchableDropdown.Empty>
							{t(repositories === undefined ? "loading" : "noRepositoryMatches")}
						</SearchableDropdown.Empty>
						<SearchableDropdown.List aria-label={t("repository")}>
							{(repo: string) => (
								<SearchableDropdown.Item key={repo} value={repo}>
									{repo}
									<SearchableDropdown.ItemIndicator />
								</SearchableDropdown.Item>
							)}
						</SearchableDropdown.List>
					</SearchableDropdown.Popup>
				</SearchableDropdown.Positioner>
			</SearchableDropdown.Portal>
		</SearchableDropdown.Root>
	);
}
