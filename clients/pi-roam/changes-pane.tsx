import { Button, Heading, Text } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	type CodeColors,
	CodeLines,
	codeLanguage,
	ErrorLine,
	type ShownLines,
	useAction,
	useCodeColors,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { age } from "./agent-list.tsx";
import styles from "./changes-pane.module.css";
import type { AgentChanges, ChangedFile } from "./contract.ts";
import { messages } from "./messages.ts";
import { parsePatch, sideRange } from "./patch-model.ts";

// agent-default (not a user rule): 2026-12-21. Longer diffs start closed.
const OPEN_ROWS = 300;

export type ChangesRead = {
	readonly changes: AgentChanges | undefined;
	readonly error: string | undefined;
	readonly pending: boolean;
	readonly refresh: () => void;
};

/** An agent's changes, read again whenever `when` changes; `read` is `undefined` until it can be called. */
export function useChanges(read: ((ctx: Context) => Promise<AgentChanges>) | undefined, when: string): ChangesRead {
	const { overlap, error, pending } = useAction();
	const [changes, setChanges] = useState<AgentChanges | undefined>(undefined);
	const latest = useRef(read);
	latest.current = read;
	const going = useRef({ busy: false, again: false });
	const refresh = useCallback(async () => {
		const state = going.current;
		if (state.busy) {
			state.again = true;
			return;
		}
		state.busy = true;
		do {
			state.again = false;
			const call = latest.current;
			if (call === undefined) break;
			const result = await overlap(call);
			if (result.kind === "done") setChanges(result.value);
		} while (state.again);
		state.busy = false;
	}, [overlap]);
	const ready = read !== undefined;
	// biome-ignore lint/correctness/useExhaustiveDependencies: `when` reads it again.
	useEffect(() => {
		if (ready) void refresh();
	}, [ready, when, refresh]);
	return { changes, error, pending, refresh: () => void refresh() };
}

function totals(changes: AgentChanges) {
	const files = changes.repos.flatMap((repo) => repo.files);
	return {
		files: files.length + changes.more,
		additions: files.reduce((sum, file) => sum + file.additions, 0),
		deletions: files.reduce((sum, file) => sum + file.deletions, 0),
	};
}

/** The bar that opens the changes; nothing while there are none. */
export function ChangesBar({
	changes,
	open,
	onOpen,
}: {
	readonly changes: AgentChanges | undefined;
	readonly open: boolean;
	readonly onOpen: (open: boolean) => void;
}) {
	const { t } = useMessages(messages);
	if (changes === undefined) return null;
	const { files, additions, deletions } = totals(changes);
	if (files === 0) return null;
	return (
		<button
			type="button"
			className={styles.bar}
			aria-expanded={open}
			data-cloud-changes={files}
			onClick={() => onOpen(!open)}
		>
			{t("filesChanged", files)}
			<Counts additions={additions} deletions={deletions} />
		</button>
	);
}

export function ChangesPane({ read, onClose }: { readonly read: ChangesRead; readonly onClose: () => void }) {
	const { t } = useMessages(messages);
	const { changes, error, pending, refresh } = read;
	return (
		<section className={styles.pane} aria-label={t("changes")} data-cloud-changes-pane="">
			<header className={styles.header}>
				<div className={styles.title}>
					<Heading level={2} size={5}>
						{t("changes")}
					</Heading>
					{changes?.state === "saved" && (
						<Text className={styles.muted}>{t("changesAsOf", age(changes.capturedAt))}</Text>
					)}
				</div>
				<Button density="compact" hierarchy="tertiary" pending={pending} onClick={refresh}>
					{t("refresh")}
				</Button>
				<Button density="compact" hierarchy="tertiary" data-cloud-changes-close="" onClick={onClose}>
					{t("close")}
				</Button>
			</header>
			<div className={styles.files}>
				<ErrorLine text={error} />
				{changes === undefined && error === undefined && <Text>{t("loading")}</Text>}
				{changes !== undefined && changes.repos.length === 0 && (
					<Text>
						{t(
							changes.state === "runner"
								? "changesRunner"
								: changes.state === "none"
									? "changesNone"
									: "changesEmpty",
						)}
					</Text>
				)}
				{changes?.repos.map((repo) => (
					<div key={repo.path} className={styles.repo} data-cloud-repo={repo.path}>
						<div className={styles.muted}>
							{repo.path === "" ? t("looseFiles") : repo.path === "." ? t("workspace") : repo.path}
							{repo.branch !== undefined && ` · ${repo.branch}`}
						</div>
						{repo.files.map((file) => (
							<FileChange key={file.path} file={file} />
						))}
					</div>
				))}
				{changes !== undefined && changes.more > 0 && <Text>{t("moreFiles", changes.more)}</Text>}
			</div>
		</section>
	);
}

function FileChange({ file }: { readonly file: ChangedFile }) {
	const { t } = useMessages(messages);
	const patch = useMemo(() => (file.patch === undefined ? undefined : parsePatch(file.patch)), [file.patch]);
	const [open, setOpen] = useState(patch !== undefined && patch.rows.length <= OPEN_ROWS);
	const slash = file.path.lastIndexOf("/") + 1;
	return (
		<details
			className={styles.file}
			open={open}
			onToggle={(event) => setOpen(event.currentTarget.open)}
			data-cloud-file={file.path}
		>
			<summary title={file.path}>
				<span className={styles.path}>
					<span className={styles.muted}>{file.path.slice(0, slash)}</span>
					{file.path.slice(slash)}
				</span>
				{file.status !== "modified" && <span className={styles.muted}>{t(file.status)}</span>}
				<Counts additions={file.additions} deletions={file.deletions} />
			</summary>
			{open && (
				<>
					{file.from !== undefined && <div className={styles.note}>{t("renamedFrom", file.from)}</div>}
					{patch !== undefined ? (
						<Diff patch={patch} language={codeLanguage(file.path)} />
					) : (
						<div className={styles.note}>
							{t(file.binary === true ? "binaryFile" : file.omitted === true ? "longDiff" : "noTextChange")}
						</div>
					)}
				</>
			)}
		</details>
	);
}

function Counts({ additions, deletions }: { readonly additions: number; readonly deletions: number }) {
	if (additions === 0 && deletions === 0) return null;
	return (
		<span className={styles.counts}>
			{additions > 0 && <span className={styles.added}>+{additions}</span>}
			{deletions > 0 && <span className={styles.removed}>−{deletions}</span>}
		</span>
	);
}

const NO_COLORS: CodeColors = { from: 0, lines: [] };

const Diff = memo(function Diff({
	patch,
	language,
}: {
	readonly patch: ReturnType<typeof parsePatch>;
	readonly language: string | undefined;
}) {
	const { rows } = patch;
	const [shown, setShown] = useState<ShownLines>();
	const lines = useMemo(() => rows.map((row) => row.text), [rows]);
	const old = useCodeColors(patch.old, language, sideRange(rows, "oldIndex", shown));
	const added = useCodeColors(patch.new, language, sideRange(rows, "newIndex", shown));
	const line = useCallback(
		(index: number): ReactNode => {
			const row = rows[index];
			if (row === undefined) return null;
			const side = row.kind === "remove" ? old : added;
			const at = row.kind === "remove" ? row.oldIndex : row.newIndex;
			const tokens = at === undefined ? undefined : side.lines[at - side.from];
			return (
				<span className={styles.row} data-kind={row.kind}>
					<span className={styles.number}>{row.kind === "remove" ? row.old : row.new}</span>
					<span className={styles.sign}>{row.kind === "add" ? "+" : row.kind === "remove" ? "−" : ""}</span>
					<span className={styles.text}>
						{tokens === undefined
							? row.text
							: tokens.map((token, place) => (
									// biome-ignore lint/suspicious/noArrayIndexKey: a line's tokens have no other identity.
									<span key={place} style={{ color: token.color }}>
										{token.content}
									</span>
								))}
					</span>
				</span>
			);
		},
		[rows, old, added],
	);
	return (
		<div className={styles.diff} data-selectable="">
			<CodeLines lines={lines} colors={NO_COLORS} onShown={setShown} line={line} />
		</div>
	);
});
