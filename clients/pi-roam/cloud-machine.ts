import { posix } from "node:path";
import type { FolderPath } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv, Result } from "@earendil-works/pi-roam/v1/server";
import { FileError } from "@earendil-works/pi-roam/v1/server";
import type { KeptTerminals, MachineConnector } from "@earendil-works/pi-roam/v1/server/environments";
import { CloudMachine } from "./contract.ts";
import { gone, type Sandboxes } from "./sandboxes.ts";

/** Pi puts a session's folder at `scratch/<session id>` beside a machine's uploads folder. */
const HOME = "/cloud";
const UPLOADS = `${HOME}/uploads`;
const SESSION = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const IN_SESSION = new RegExp(`^${HOME}/(?:scratch|uploads)/(${SESSION})(?:/|$)`);
const SESSION_FOLDER = new RegExp(`^${HOME}/scratch/${SESSION}$`);

/** The id of the Cloud machine's files, which tells them from other machines'. */
export const CLOUD_FILES = "tmustier.cloud";

const OWN_FOLDER = "Each cloud session has a folder of its own: choose Scratch folder.";

/** The machine cloud sessions work on. A path on it says whose sandbox it is in. */
export function cloudConnector(sandboxes: () => Sandboxes): MachineConnector {
	return {
		kind: CloudMachine.name,
		connect: async () => {
			const open = sandboxes();
			return {
				host: {
					env: cloudFiles((session) => open.files(session)),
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

export function sessionOf(path: string): string | undefined {
	return IN_SESSION.exec(posix.resolve(HOME, path))?.[1];
}

type Failure = { readonly ok: false; readonly error: FileError };
const refuse = (error: FileError): Failure => ({ ok: false, error });

export function cloudFiles(files: (session: string) => ExecutionEnv): ExecutionEnv {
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
	// A session's folder is always there, so asking for it wakes no sandbox.
	return {
		id: CLOUD_FILES,
		cwd: HOME,
		absolutePath: async (path) => ({ ok: true, value: posix.resolve(HOME, path) }),
		joinPath: async (parts) => ({ ok: true, value: posix.join(...parts) }),
		canonicalPath: async (path, context) =>
			isSessionFolder(path)
				? { ok: true, value: posix.resolve(HOME, path) }
				: at(path, (env, full) => env.canonicalPath(full, context)),
		exists: async (path, context) =>
			isSessionFolder(path) ? { ok: true, value: true } : at(path, (env, full) => env.exists(full, context)),
		fileInfo: async (path, context) => {
			if (!isSessionFolder(path)) return at(path, (env, full) => env.fileInfo(full, context));
			const full = posix.resolve(HOME, path);
			return { ok: true, value: { name: posix.basename(full), path: full, kind: "directory", size: 0, mtimeMs: 0 } };
		},
		createDir: async (path, options, context) =>
			isSessionFolder(path) ? done() : at(path, (env, full) => env.createDir(full, options, context)),
		listDir: (path, context) => at(path, (env, full) => env.listDir(full, context)),
		openDirReader: (path, context) => at(path, (env, full) => env.openDirReader(full, context)),
		listFiles: (path, options, context) =>
			at(path, async (env, full) => (await env.listFiles?.(full, options, context)) ?? unplaced(full)),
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
