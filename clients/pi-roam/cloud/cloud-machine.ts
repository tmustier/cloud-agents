import { posix } from "node:path";
import type { FolderPath } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv, Result } from "@earendil-works/pi-roam/v1/server";
import { FileError } from "@earendil-works/pi-roam/v1/server";
import type { KeptTerminals, MachineConnector } from "@earendil-works/pi-roam/v1/server/environments";
import { HOME, repoIn, SESSION } from "./cloud-paths.ts";
import { CloudMachine } from "./contract.ts";
import { gone, type Sandboxes } from "./sandboxes.ts";

const UPLOADS = `${HOME}/uploads`;
const IN_SESSION = new RegExp(`^${HOME}/(?:scratch|agents|uploads)/(${SESSION})(?:/|$)`);
const SESSION_FOLDER = new RegExp(`^${HOME}/(?:scratch|agents)/${SESSION}$`);

/** The id of the Cloud machine's files, which tells them from other machines'. */
export const CLOUD_FILES = "tmustier.cloud";

const OWN_FOLDER = "Each cloud session has a folder of its own: choose Scratch folder or a repository.";

/** The GitHub repositories to offer as folders, `owner/name`, last worked in first. */
export type Repositories = () => Promise<readonly string[]>;

/** The machine cloud sessions work on. A path on it says whose sandbox it is in. */
export function cloudConnector(sandboxes: () => Sandboxes, repositories: Repositories): MachineConnector {
	return {
		kind: CloudMachine.name,
		connect: async () => {
			const open = sandboxes();
			return {
				host: {
					env: cloudFiles((session) => open.files(session), repositories),
					// Pi Roam brands full paths and exports no parser for them.
					home: HOME as FolderPath,
					hidden: [],
					platform: "posix",
					uploads: UPLOADS,
					terminals: cloudTerminals(open),
					fetch: async () => {
						throw new Error("Pi can't open web addresses from a cloud session's sandbox yet.");
					},
				},
				close: () => open.close(),
			};
		},
	};
}

export function isSessionFolder(path: string): boolean {
	return SESSION_FOLDER.test(posix.resolve(HOME, path));
}

/** The session or agent whose sandbox `path` is in. */
export function sessionOf(path: string): string | undefined {
	return IN_SESSION.exec(posix.resolve(HOME, path))?.[1];
}

type Failure = { readonly ok: false; readonly error: FileError };
const refuse = (error: FileError): Failure => ({ ok: false, error });

type Value<T> = T extends { readonly ok: true; readonly value: infer V } ? V : never;
type FileInfo = Value<Awaited<ReturnType<ExecutionEnv["fileInfo"]>>>;
type DirReader = Value<Awaited<ReturnType<ExecutionEnv["openDirReader"]>>>;

const directory = (path: string): FileInfo => ({
	name: posix.basename(path),
	path,
	kind: "directory",
	size: 0,
	mtimeMs: 0,
});

/** The folders above the sessions' own: home, each repository's owner, each repository. */
async function offered(path: string, repositories: Repositories): Promise<readonly FileInfo[] | undefined> {
	const repos = await repositories();
	if (path === HOME) {
		return [...new Set(repos.map((repo) => posix.dirname(repo)))].map((owner) => directory(`${HOME}/${owner}`));
	}
	const below = repos.filter((repo) => `${HOME}/${posix.dirname(repo)}` === path);
	if (below.length > 0) return below.map((repo) => directory(`${HOME}/${repo}`));
	return repos.includes(repoIn(path)) ? [] : undefined;
}

export function cloudFiles(files: (session: string) => ExecutionEnv, repositories: Repositories): ExecutionEnv {
	const done = async () => ({ ok: true as const, value: undefined });
	const unplaced = (path?: string) => refuse(new FileError("not_supported", OWN_FOLDER, path));
	/** Runs `use` where `path` is. */
	const at = async <T>(
		path: string,
		use: (env: ExecutionEnv, path: string) => Promise<Result<T, FileError>>,
	): Promise<Result<T, FileError>> => {
		const full = posix.resolve(HOME, path);
		const session = sessionOf(full);
		return session === undefined ? unplaced(full) : use(files(session), full);
	};
	/** Runs `use` on what is offered at `path`, else `inside` where `path` is in a session's sandbox. */
	const above = async <T>(
		path: string,
		use: (entries: readonly FileInfo[], path: string) => T,
		inside: (env: ExecutionEnv, path: string) => Promise<Result<T, FileError>>,
	): Promise<Result<T, FileError>> => {
		const full = posix.resolve(HOME, path);
		if (sessionOf(full) !== undefined) return at(full, inside);
		if (full !== HOME && !full.startsWith(`${HOME}/`)) return unplaced(full);
		const entries = await offered(full, repositories);
		return entries === undefined
			? refuse(new FileError("not_found", "There is no such repository.", full))
			: { ok: true, value: use(entries, full) };
	};
	// A session's folder is always there, so asking for it wakes no sandbox.
	return {
		id: CLOUD_FILES,
		cwd: HOME,
		absolutePath: async (path) => ({ ok: true, value: posix.resolve(HOME, path) }),
		joinPath: async (parts) => ({ ok: true, value: posix.join(...parts) }),
		canonicalPath: async (path, context) =>
			isSessionFolder(path)
				? { ok: true, value: posix.resolve(HOME, path) }
				: above(
						path,
						(_entries, full) => full,
						(env, full) => env.canonicalPath(full, context),
					),
		exists: async (path, context) => {
			if (isSessionFolder(path)) return { ok: true, value: true };
			const found = await above(
				path,
				() => true,
				(env, full) => env.exists(full, context),
			);
			return !found.ok && found.error.code === "not_found" ? { ok: true, value: false } : found;
		},
		fileInfo: async (path, context) => {
			if (isSessionFolder(path)) return { ok: true, value: directory(posix.resolve(HOME, path)) };
			return above(
				path,
				(_entries, full) => directory(full),
				(env, full) => env.fileInfo(full, context),
			);
		},
		createDir: async (path, options, context) =>
			isSessionFolder(path) ? done() : at(path, (env, full) => env.createDir(full, options, context)),
		listDir: (path, context) =>
			above(
				path,
				(entries) => [...entries],
				(env, full) => env.listDir(full, context),
			),
		openDirReader: (path, context) =>
			above(
				path,
				(entries): DirReader => ({
					next: async () => ({ ok: true, value: { entries: [...entries], done: true } }),
					close: async () => {},
				}),
				(env, full) => env.openDirReader(full, context),
			),
		listFiles: async (path, options, context) => {
			const full = posix.resolve(HOME, path);
			if (full !== HOME) {
				return at(full, async (env) => (await env.listFiles?.(full, options, context)) ?? unplaced(full));
			}
			const entries = (await repositories()).map((repo) => ({ path: repo, kind: "directory" as const }));
			return { ok: true, value: { entries, truncated: false } };
		},
		openFileSearch: (path, options, context) =>
			at(path, async (env, full) => (await env.openFileSearch?.(full, options, context)) ?? unplaced(full)),
		readTextFile: (path, context) => at(path, (env, full) => env.readTextFile(full, context)),
		openTextLineReader: (path, context) => at(path, (env, full) => env.openTextLineReader(full, context)),
		readTextLines: (path, options, context) => at(path, (env, full) => env.readTextLines(full, options, context)),
		readBinaryFile: (path, context) => at(path, (env, full) => env.readBinaryFile(full, context)),
		openBinaryReader: (path, options, context) =>
			at(path, (env, full) => env.openBinaryReader(full, options, context)),
		writeFile: (path, content, context) => at(path, (env, full) => env.writeFile(full, content, context)),
		appendFile: (path, content, context) => at(path, (env, full) => env.appendFile(full, content, context)),
		truncateFile: (path, size, context) => at(path, (env, full) => env.truncateFile(full, size, context)),
		flushFile: (path, context) => at(path, (env, full) => env.flushFile(full, context)),
		flushDir: (path, context) => at(path, (env, full) => env.flushDir(full, context)),
		remove: (path, options, context) => at(path, (env, full) => env.remove(full, options, context)),
		renameFile: async (from, to, context) => {
			if (sessionOf(from) !== sessionOf(to))
				return refuse(new FileError("not_supported", "Files can't move between cloud sessions.", to));
			return at(from, (env, full) => env.renameFile(full, posix.resolve(HOME, to), context));
		},
		watch: async ([target]) =>
			refuse(new FileError("not_supported", "Cloud sessions don't report file changes.", target?.path)),
		createTempDir: async () => unplaced(),
		createTempFile: async () => unplaced(),
		exec: async (command, options, context) => {
			const session = sessionOf(options?.cwd ?? HOME);
			if (session === undefined) throw new Error(OWN_FOLDER);
			return files(session).exec(command, options, context);
		},
		cleanup: async () => {},
	};
}

/** Kept terminals under ids that say whose sandbox they are in, `<session>.<pi-env's id>`. */
export function cloudTerminals(sandboxes: Sandboxes): KeptTerminals {
	const parse = (id: string): [session: string, kept: string] => {
		const dot = id.indexOf(".");
		if (dot === -1) throw gone();
		return [id.slice(0, dot), id.slice(dot + 1)];
	};
	return {
		open: async (options) => {
			const session = sessionOf(options.cwd);
			if (session === undefined) throw new Error(OWN_FOLDER);
			return sandboxes.openTerminal(session, options);
		},
		attach: async (options) => {
			const [session, id] = parse(options.id);
			return sandboxes.attachTerminal(session, { ...options, id });
		},
		list: (scope) => sandboxes.listTerminals(scope),
		close: async (scope, kept) => {
			const [session, id] = parse(kept);
			await sandboxes.closeTerminal(session, scope, id);
		},
	};
}
